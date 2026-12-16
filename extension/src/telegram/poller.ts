// Receiving, in the worker. An alarm looks for messages every 30 seconds. For ten minutes after a message, and while a
// pairing code waits, each look waits up to 25 seconds for one, so most arrive at once. Looks follow each other without
// a pause only while messages come in or a task runs, when the worker is at work anyway. Telegram allows one request at
// a time for a bot, so there is never more than one.
import { getUpdates, redact, sleep } from './bot-api';
import type { TelegramError, TelegramUpdate } from './bot-api';
import { RECENT_UPDATES, isPairing, offsetOf, telegramStorage, updateState } from './store';
import type { TelegramProblem, TelegramState } from './store';

export const ALARM = 'na-telegram';
const ACTIVE_MS = 10 * 60_000;
/** Chrome stops a worker after 30 seconds without an event, so a wait is shorter. */
const WAIT_S = 25;
/** A 409 right after another request of our own was cut off is normal; only a lasting one is another browser. */
const CONFLICTS = 3;

export interface PollerHooks {
  handle(update: TelegramUpdate, state: TelegramState): Promise<void>;
  /** A task's result is still owed. */
  busy(): boolean;
  /** Polling stopped until the user acts. */
  stopped(problem: TelegramProblem, state: TelegramState): void;
}

/** What stops polling for good, or null. An unknown bot is a 404. */
function problemOf({ code }: TelegramError): TelegramProblem | null {
  return code === 401 || code === 404 ? 'unauthorized' : code === 409 ? 'conflict' : null;
}

/**
 * Handles updates one by one. The offset moves after each, so one the worker was killed in comes again, and one that
 * was handled does not run twice. One that fails is not tried again: it may have started something.
 */
export async function handleUpdates(
  updates: TelegramUpdate[],
  token: string,
  handle: PollerHooks['handle'],
): Promise<void> {
  for (const update of updates) {
    const state = await telegramStorage.get();
    // Disconnected meanwhile.
    if (state?.token !== token) return;
    if (!state.recent.includes(update.update_id))
      await handle(update, state).catch(error => console.error('[telegram] message failed', error));
    await updateState(token, s => ({
      ...s,
      offset: update.update_id + 1,
      updatedAt: Date.now(),
      recent: [...s.recent.filter(id => id !== update.update_id), update.update_id].slice(-RECENT_UPDATES),
    }));
  }
}

export class Poller {
  #current: { abort: AbortController; done: Promise<void> } | null = null;
  /** Telegram asked to wait until then. */
  #notBefore = 0;

  constructor(readonly hooks: PollerHooks) {}

  /** Starts receiving with the stored bot: after connecting, and at worker start when the alarm is gone. */
  async start(): Promise<void> {
    await this.#halt();
    this.#notBefore = 0;
    await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    this.tick();
  }

  async stop(): Promise<void> {
    await chrome.alarms.clear(ALARM);
    await this.#halt();
  }

  /** The alarm. */
  tick(): void {
    if (this.#current || Date.now() < this.#notBefore) return;
    const abort = new AbortController();
    const done = this.#receive(abort.signal)
      .catch(error => console.error('[telegram] receiving failed', redact(String(error))))
      .finally(() => {
        this.#current = null;
      });
    this.#current = { abort, done };
  }

  /** Cuts a waiting request off, and lets the message being handled finish. */
  async #halt(): Promise<void> {
    this.#current?.abort.abort();
    await this.#current?.done;
  }

  async #receive(signal: AbortSignal): Promise<void> {
    let conflicts = 0;
    while (!signal.aborted) {
      const state = await telegramStorage.get();
      if (!state || state.problem) {
        await chrome.alarms.clear(ALARM);
        return;
      }
      let updates: TelegramUpdate[] = [];
      try {
        updates = await getUpdates(state.token, offsetOf(state), this.#wait(state), signal);
        conflicts = 0;
      } catch (error) {
        if (signal.aborted) return;
        const problem = problemOf(error as TelegramError);
        if (problem === 'unauthorized' || (problem && ++conflicts >= CONFLICTS)) {
          await updateState(state.token, s => ({ ...s, problem }));
          await chrome.alarms.clear(ALARM);
          this.hooks.stopped(problem, state);
          return;
        }
        const { retryAfter } = error as TelegramError;
        if (retryAfter) {
          this.#notBefore = Date.now() + retryAfter * 1000;
          return;
        }
        // No network: the next alarm looks again.
        if (!problem) return;
        await sleep(3_000);
        continue;
      }
      if (signal.aborted) return;
      await handleUpdates(updates, state.token, this.hooks.handle);
      if (!updates.length && !this.hooks.busy()) return;
    }
  }

  /** How long Telegram may hold a request open: not at all when nobody has written for a while. */
  #wait(state: TelegramState): number {
    const active = Date.now() - state.updatedAt < ACTIVE_MS;
    return active || this.hooks.busy() || isPairing(state) ? WAIT_S : 0;
  }
}
