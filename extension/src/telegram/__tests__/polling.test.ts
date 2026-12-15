import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TelegramError } from '../bot-api';
import type { TelegramUpdate } from '../bot-api';
import { pollLoop } from '../long-poll';
import type { Polled, PolledReply } from '../long-poll';
import type { TelegramState } from '../store';
import { TOKEN, fakeStorage, message, stateWith } from './fakes';

describe('handling updates', () => {
  const KEY = 'na.telegram';
  let stored: Record<string, unknown>;
  const state = () => stored[KEY] as TelegramState | null;
  const load = async (initial: Partial<TelegramState> = {}) => {
    const fake = fakeStorage({ [KEY]: stateWith(initial) });
    stored = fake.stored;
    vi.stubGlobal('chrome', fake.chrome);
    vi.resetModules();
    return import('../poller');
  };

  beforeEach(() => vi.unstubAllGlobals());

  it('moves the offset only after an update was handled', async () => {
    const { handleUpdates } = await load();
    const seen: number[] = [];
    await handleUpdates([message('a', { id: 5 }), message('b', { id: 6 })], TOKEN, async (_, s) => {
      seen.push(s.offset);
    });
    expect(seen).toEqual([0, 6]);
    expect(state()).toMatchObject({ offset: 7, recent: [5, 6] });
  });

  it('handles an update once, though its ID may be lower than the last', async () => {
    const { handleUpdates } = await load({ recent: [900], offset: 901 });
    const handle = vi.fn(async () => undefined);
    await handleUpdates([message('again', { id: 900 }), message('new', { id: 12 })], TOKEN, handle);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(state()).toMatchObject({ offset: 13, recent: [900, 12] });
  });

  it('goes on after one that fails, and stops when the bot is disconnected', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { handleUpdates } = await load();
    const handle = vi.fn(async (u: TelegramUpdate) => {
      if (u.update_id === 1) throw new Error('no');
      stored[KEY] = null;
    });
    await handleUpdates([message('a'), message('b', { id: 2 }), message('c', { id: 3 })], TOKEN, handle);
    expect(handle).toHaveBeenCalledTimes(2);
    expect(state()).toBeNull();
    log.mockRestore();
  });

  it('leaves out an offset that is a week old', async () => {
    await load();
    const { offsetOf } = await import('../store');
    const now = Date.now();
    expect(offsetOf(stateWith({ offset: 5, updatedAt: now - 86_400_000 }), now)).toBe(5);
    expect(offsetOf(stateWith({ offset: 5, updatedAt: now - 7 * 86_400_000 }), now)).toBe(0);
  });

  it('makes codes a start link can carry', async () => {
    await load();
    const { newPairing } = await import('../store');
    expect(newPairing().code).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(newPairing().code).not.toBe(newPairing().code);
  });
});

describe('the long poll', () => {
  const run = async (
    answers: Array<TelegramUpdate[] | TelegramError>,
    replies: Array<PolledReply | undefined>,
  ): Promise<{ offsets: number[]; reports: Polled[]; slept: number[] }> => {
    const offsets: number[] = [];
    const reports: Polled[] = [];
    const slept: number[] = [];
    await pollLoop(TOKEN, 1, new AbortController().signal, {
      getUpdates: async (_token, offset) => {
        offsets.push(offset);
        const next = answers.shift() ?? [];
        if (next instanceof TelegramError) throw next;
        return next;
      },
      report: async polled => {
        reports.push(polled);
        return replies.length ? replies.shift() : { stop: true };
      },
      sleep: async ms => void slept.push(ms),
      now: () => 0,
    });
    return { offsets, reports, slept };
  };

  it('asks on with the offset the worker confirms, until it says stop', async () => {
    const { offsets, reports } = await run([[message('a', { id: 4 })]], [{ offset: 5 }]);
    expect(offsets).toEqual([1, 5]);
    expect(reports.map(r => r.updates.length)).toEqual([1, 0]);
    expect(reports[0].botId).toBe(123456);
  });

  it('asks again for what the worker did not take', async () => {
    const { offsets } = await run([[message('a', { id: 4 })], [message('a', { id: 4 })]], [undefined]);
    expect(offsets).toEqual([1, 1]);
  });

  it('waits as long as a 429 says', async () => {
    const { slept, reports } = await run([new TelegramError(429, 'slow', 9)], []);
    expect(slept).toEqual([9000]);
    expect(reports[0].problem).toBeUndefined();
  });

  it('reports a bad token at once, and a conflict only when it lasts', async () => {
    expect((await run([new TelegramError(401, 'no')], [])).reports[0].problem).toBe('unauthorized');
    const conflict = () => new TelegramError(409, 'other');
    const go = { offset: 1 };
    const { reports } = await run([conflict(), conflict(), conflict()], [go, go]);
    expect(reports.map(r => r.problem)).toEqual([undefined, undefined, 'conflict']);
  });
});
