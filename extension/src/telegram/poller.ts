// Receiving, the worker's side. While nobody writes, an alarm looks for messages every 30 seconds; after a message, and
// while a task runs or a pairing code waits, the offscreen document polls without a pause. Telegram allows one
// request at a time for a bot, so everything here happens in turn.
import { acquireOffscreen, hasOffscreen, releaseOffscreen } from '@src/extension/offscreen';
import { getUpdates, sleep } from './bot-api';
import type { TelegramUpdate } from './bot-api';
import { problemOf } from './long-poll';
import type { Polled, PolledReply } from './long-poll';
import { RECENT_UPDATES, isPairing, offsetOf, telegramStorage, updateState } from './store';
import type { TelegramProblem, TelegramState } from './store';

export const ALARM = 'na-telegram';
const IDLE_MS = 10 * 60_000;

export interface PollerHooks {
  handle(update: TelegramUpdate, state: TelegramState): Promise<void>;
  /** A task's result is still owed. */
  busy(): boolean;
  /** Polling stopped until the user acts. */
  stopped(problem: TelegramProblem, state: TelegramState): void;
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
  #turn: Promise<unknown> = Promise.resolve();
  #ticking = false;

  constructor(readonly hooks: PollerHooks) {}

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#turn.then(work);
    this.#turn = result.catch(() => undefined);
    return result;
  }

  /** Starts receiving: after connecting, and at worker start when the alarm is gone. */
  async start(): Promise<void> {
    await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
    await this.#inTurn(async () => {
      const state = await telegramStorage.get();
      if (state && !state.problem) await this.#startLong(state);
    });
  }

  stop(): Promise<void> {
    return this.#inTurn(() => this.#stop());
  }

  /** The alarm. */
  async tick(): Promise<void> {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      await this.#inTurn(async () => {
        const state = await telegramStorage.get();
        if (!state || state.problem) return this.#stop();
        if (await this.#isLong()) return;
        if (this.#wanted(state)) return this.#startLong(state);
        const updates = await this.#look(state);
        if (!updates.length) return;
        await handleUpdates(updates, state.token, this.hooks.handle);
        const now = await telegramStorage.get();
        if (now?.token === state.token) await this.#startLong(now);
      });
    } finally {
      this.#ticking = false;
    }
  }

  /** What the offscreen document received. */
  polled(message: Polled): Promise<PolledReply> {
    return this.#inTurn(async () => {
      const state = await telegramStorage.get();
      if (!state || state.problem || state.bot.id !== message.botId) {
        // A loop of a bot that was replaced ends by itself; the new bot's loop goes on.
        if (!state || state.problem) await this.#stop();
        return { stop: true };
      }
      if (message.problem) {
        await this.#fail(message.problem, state);
        return { stop: true };
      }
      await handleUpdates(message.updates, state.token, this.hooks.handle);
      const now = await telegramStorage.get();
      if (!now) {
        await this.#stop();
        return { stop: true };
      }
      if (message.idleMs > IDLE_MS && !this.#wanted(now)) {
        await this.#stopLong();
        return { stop: true };
      }
      return { offset: offsetOf(now) };
    });
  }

  #wanted(state: TelegramState): boolean {
    return this.hooks.busy() || isPairing(state);
  }

  /** One short request. */
  async #look(state: TelegramState): Promise<TelegramUpdate[]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await getUpdates(state.token, offsetOf(state), 0);
      } catch (error) {
        const problem = problemOf(error);
        // No network, or too many requests: the next alarm looks again.
        if (!problem) return [];
        if (problem === 'unauthorized' || attempt >= 3) {
          await this.#fail(problem, state);
          return [];
        }
        await sleep(3_000);
      }
    }
  }

  async #fail(problem: TelegramProblem, state: TelegramState): Promise<void> {
    await updateState(state.token, s => ({ ...s, problem }));
    await this.#stop();
    this.hooks.stopped(problem, state);
  }

  async #isLong(): Promise<boolean> {
    if (!(await hasOffscreen())) return false;
    const answer = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'telegram-status' }).catch(() => null);
    return !!(answer as { polling?: boolean } | null)?.polling;
  }

  async #startLong(state: TelegramState): Promise<void> {
    await acquireOffscreen('telegram');
    await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'telegram-poll',
      token: state.token,
      offset: offsetOf(state),
    });
  }

  async #stopLong(): Promise<void> {
    if (await hasOffscreen())
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'telegram-stop' }).catch(() => undefined);
    await releaseOffscreen('telegram');
  }

  async #stop(): Promise<void> {
    await chrome.alarms.clear(ALARM);
    await this.#stopLong();
  }
}
