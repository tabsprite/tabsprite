import { BridgeError, clientFrame, helperFrame, PROTOCOL, results, MAX_REQUEST } from '../bridge-protocol/index.ts';
import type { AgentInput, Operation, Channel, HelperFrame, Capability } from '../bridge-protocol/index.ts';
import { pieces } from './framing.ts';
import { describe, log } from './log.ts';
import metadata from '../package.json' with { type: 'json' };

export type Send = (channel: Exclude<Channel, 'result'>, data: string) => Promise<void>;
/** What the client sends to an operation under way, in order. */
export type Inputs = AsyncIterable<AgentInput>;
export type Handler<O extends Operation = Operation> = (op: O, signal: AbortSignal, send: Send) => Promise<unknown>;
export type Helper = (op: Operation, signal: AbortSignal, send: Send, inputs: Inputs) => Promise<unknown>;

class Inbox implements Inputs {
  #waiting: AgentInput[] = [];
  #wake = Promise.withResolvers<void>();
  push(value: AgentInput) {
    this.#waiting.push(value);
    this.#wake.resolve();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.#waiting.length) yield this.#waiting.shift()!;
      this.#wake = Promise.withResolvers();
      await this.#wake.promise;
    }
  }
}

// A task's turn can reason for minutes, the user has to finish signing in, and a download can be slow.
const TIMEOUTS: Partial<Record<Capability, number>> = {
  'auth.signIn': 180_000,
  'responses.stream': 600_000,
  'antigravity.install': 600_000,
  'antigravity.signIn': 180_000,
  // A task waits for the user's confirmations. The extension ends it, and closing the port always does.
  'antigravity.run': 12 * 3_600_000,
};

function failure(requestId: string, error: unknown): HelperFrame {
  const code = error instanceof BridgeError ? error.code : 'internal_error';
  if (code === 'http_429') return { requestId, type: 'error', code: 'billing_stop', cause: code, status: 429 };
  if (code === 'response_failed') return { requestId, type: 'error', code: 'billing_stop', cause: code };
  return { requestId, type: 'error', code };
}

export async function serve(input: AsyncIterable<unknown>, write: (frame: HelperFrame) => Promise<void>, handle: Helper) {
  const seen = new Set<string>();
  const active = new Map<string, { controller: AbortController; inbox: Inbox }>();
  const pending = new Set<Promise<void>>();
  let methods: Capability[] | undefined;
  let closed = false;
  const send = async (frame: HelperFrame) => {
    if (!closed) await write(helperFrame.parse(frame));
  };
  async function run(op: Operation, controller: AbortController, inbox: Inbox) {
    const { requestId, method } = op;
    const timeout = AbortSignal.timeout(TIMEOUTS[method] ?? 120_000);
    const signal = AbortSignal.any([timeout, controller.signal]);
    let count = 0;
    async function chunk(channel: Channel, value: string) {
      for (const data of pieces(value)) {
        signal.throwIfAborted();
        await send({ type: 'stream-chunk', requestId, seq: count++, channel, data });
      }
    }
    let terminal: HelperFrame;
    try {
      const result = await handle(op, signal, chunk, inbox);
      signal.throwIfAborted();
      if (method !== 'responses.stream' && method !== 'antigravity.run') {
        const json = JSON.stringify(results[method].parse(result));
        if (Buffer.byteLength(json) > MAX_REQUEST) throw new BridgeError('too_large');
        await chunk('result', json);
      }
      signal.throwIfAborted();
      terminal = { type: 'stream-end', requestId, count };
    } catch (error) {
      log('failed', { method, cancelled: controller.signal.aborted, timeout: timeout.aborted, ...describe(error) });
      terminal = failure(
        requestId,
        signal.aborted ? new BridgeError(timeout.aborted ? 'timeout' : 'cancelled') : error,
      );
    }
    active.delete(requestId);
    await send(terminal);
  }
  try {
    for await (const value of input) {
      const frame = clientFrame.parse(value);
      const { requestId } = frame;
      if (frame.type === 'cancel' && methods) {
        active.get(requestId)?.controller.abort();
        continue;
      }
      if (frame.type === 'agent-input' && methods?.includes('antigravity.run')) {
        // One for a task that has just ended is late, not wrong.
        active.get(requestId)?.inbox.push(frame.input);
        continue;
      }
      if (seen.has(requestId) || seen.size >= 1024) break;
      seen.add(requestId);
      if (frame.type === 'hello' && !methods) {
        if (frame.protocol !== PROTOCOL) {
          await send({ type: 'error', requestId, code: 'version_mismatch' });
          break;
        }
        methods = frame.capabilities;
        await send({
          type: 'hello-ack',
          requestId,
          protocol: PROTOCOL,
          helperVersion: metadata.version,
          capabilities: methods,
        });
        continue;
      }
      if (frame.type !== 'request' || !methods) break;
      if (!methods.includes(frame.method)) {
        await send({ type: 'error', requestId, code: 'unsupported_capability' });
        continue;
      }
      if (active.size >= 8) {
        await send({ type: 'error', requestId, code: 'unavailable' });
        continue;
      }
      const controller = new AbortController();
      const inbox = new Inbox();
      active.set(requestId, { controller, inbox });
      const task = run(frame, controller, inbox);
      pending.add(task);
      void task.then(
        () => pending.delete(task),
        () => {
          closed = true;
          for (const { controller } of active.values()) controller.abort();
        },
      );
    }
  } finally {
    closed = true;
    for (const { controller } of active.values()) controller.abort();
    await Promise.allSettled(pending);
  }
}
