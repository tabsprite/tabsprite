// Long polling, in the offscreen document: the worker sleeps after 30 seconds without work, so it cannot wait for a
// message itself. Each answer goes to the worker, and the next request uses the offset the worker gives back once it
// has handled them. If the worker does not answer, the same updates are asked for again.
import { botIdOf, getUpdates, sleep } from './bot-api';
import type { TelegramError, TelegramUpdate } from './bot-api';
import type { TelegramProblem } from './store';

/** Offscreen document → worker, after every request, so the worker can also end a loop nobody needs. */
export const TELEGRAM_POLLED = 'na.telegram.polled';

export interface Polled {
  type: typeof TELEGRAM_POLLED;
  botId: number;
  updates: TelegramUpdate[];
  /** How long no message has come. */
  idleMs: number;
  /** Set when polling cannot go on. */
  problem?: TelegramProblem;
}

export type PolledReply = { offset: number } | { stop: true };

const WAIT_S = 25;
/** A 409 right after another request of our own was cut off is normal; only a lasting one is another browser. */
const CONFLICTS = 3;

export interface PollPorts {
  getUpdates: typeof getUpdates;
  report(polled: Polled): Promise<PolledReply | undefined>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/** What stops polling for good, or null. An unknown bot is a 404. */
export function problemOf(error: unknown): TelegramProblem | null {
  const code = (error as TelegramError).code;
  return code === 401 || code === 404 ? 'unauthorized' : code === 409 ? 'conflict' : null;
}

export async function pollLoop(token: string, offset: number, signal: AbortSignal, ports: PollPorts): Promise<void> {
  let lastMessage = ports.now();
  let conflicts = 0;
  while (!signal.aborted) {
    let updates: TelegramUpdate[] = [];
    let problem: TelegramProblem | null = null;
    try {
      updates = await ports.getUpdates(token, offset, WAIT_S, signal);
      conflicts = 0;
    } catch (error) {
      if (signal.aborted) return;
      problem = problemOf(error);
      if (problem === 'conflict' && ++conflicts < CONFLICTS) problem = null;
      if (!problem) await ports.sleep(((error as TelegramError).retryAfter ?? 5) * 1000);
    }
    if (signal.aborted) return;
    if (updates.length) lastMessage = ports.now();
    const reply = await ports
      .report({
        type: TELEGRAM_POLLED,
        botId: botIdOf(token),
        updates,
        idleMs: ports.now() - lastMessage,
        ...(problem ? { problem } : {}),
      })
      .catch(() => undefined);
    if (!reply) await ports.sleep(3_000);
    else if ('stop' in reply) return;
    else offset = reply.offset;
  }
}

let current: AbortController | null = null;

export const isPolling = (): boolean => current !== null;

function start(token: string, offset: number): void {
  current?.abort();
  const controller = new AbortController();
  current = controller;
  void pollLoop(token, offset, controller.signal, {
    getUpdates,
    report: polled => chrome.runtime.sendMessage(polled),
    sleep,
    now: Date.now,
  }).finally(() => {
    if (current === controller) current = null;
  });
}

/** The worker's commands. */
export function listenForPolling(): void {
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.target !== 'offscreen') return;
    if (message.type === 'telegram-poll') {
      start(message.token as string, message.offset as number);
      reply({ ok: true });
    } else if (message.type === 'telegram-stop') {
      current?.abort();
      current = null;
      reply({ ok: true });
    } else if (message.type === 'telegram-status') {
      reply({ polling: isPolling() });
    }
  });
}
