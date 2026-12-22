import { BridgeError, clientFrame, hostFrame, PROTOCOL, results, MAX_REQUEST } from '../bridge-protocol/index.ts';
import type { Operation, Channel, HostFrame, Capability } from '../bridge-protocol/index.ts';
import { pieces } from './framing.ts';
import { describe, log } from './log.ts';
import metadata from '../package.json' with { type: 'json' };

export type Send = (channel: Exclude<Channel, 'result'>, data: string) => Promise<void>;
export type Handler<O extends Operation = Operation> = (op: O, signal: AbortSignal, send: Send) => Promise<unknown>;

// A task's turn can reason for minutes, the user has to finish signing in, and a download can be slow.
const TIMEOUTS: Partial<Record<Capability, number>> = {
  'auth.signIn': 180_000,
  'responses.stream': 600_000,
  'antigravity.install': 600_000,
  'antigravity.signIn': 180_000,
};

function failure(requestId: string, error: unknown): HostFrame {
  const code = error instanceof BridgeError ? error.code : 'internal_error';
  if (code === 'http_429') return { requestId, type: 'error', code: 'billing_stop', cause: code, status: 429 };
  if (code === 'response_failed') return { requestId, type: 'error', code: 'billing_stop', cause: code };
  return { requestId, type: 'error', code };
}

export async function serve(
  input: AsyncIterable<unknown>,
  write: (frame: HostFrame) => Promise<void>,
  handle: Handler,
) {
  const seen = new Set<string>();
  const active = new Map<string, AbortController>();
  const pending = new Set<Promise<void>>();
  let methods: Capability[] | undefined;
  let closed = false;
  const send = async (frame: HostFrame) => {
    if (!closed) await write(hostFrame.parse(frame));
  };
  async function run(op: Operation, controller: AbortController) {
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
    let terminal: HostFrame;
    try {
      const result = await handle(op, signal, chunk);
      signal.throwIfAborted();
      if (method !== 'responses.stream') {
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
        active.get(requestId)?.abort();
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
          hostVersion: metadata.version,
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
      active.set(requestId, controller);
      const task = run(frame, controller);
      pending.add(task);
      void task.then(
        () => pending.delete(task),
        () => {
          closed = true;
          for (const c of active.values()) c.abort();
        },
      );
    }
  } finally {
    closed = true;
    for (const c of active.values()) c.abort();
    await Promise.allSettled(pending);
  }
}
