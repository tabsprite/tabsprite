import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TelegramUpdate } from '../bot-api';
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

describe('receiving', () => {
  const KEY = 'na.telegram';
  type Answer = TelegramUpdate[] | { code: number; retryAfter?: number };
  /** Polls with the given answers, then with none; `waits` are the timeouts asked for. */
  const receive = async (initial: Partial<TelegramState>, answers: Answer[], busy: () => boolean = () => false) => {
    const fake = fakeStorage({ [KEY]: stateWith(initial) });
    const alarms = new Set<string>();
    const asked: Array<{ offset?: number; timeout: number }> = [];
    let open = 0;
    vi.stubGlobal('chrome', {
      ...fake.chrome,
      alarms: { create: async (name: string) => alarms.add(name), clear: async (name: string) => alarms.delete(name) },
    });
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      expect(++open).toBe(1);
      asked.push(JSON.parse(init.body as string));
      await Promise.resolve();
      open--;
      const next = answers.shift() ?? [];
      return Response.json(
        Array.isArray(next)
          ? { ok: true, result: next }
          : { ok: false, error_code: next.code, description: 'no', parameters: { retry_after: next.retryAfter } },
      );
    });
    vi.resetModules();
    const { Poller } = await import('../poller');
    const handled: number[] = [];
    const stopped: string[] = [];
    const poller = new Poller({
      handle: async update => void handled.push(update.update_id),
      busy,
      stopped: problem => void stopped.push(problem),
    });
    await poller.start();
    const settle = () => vi.advanceTimersByTimeAsync(20_000);
    await settle();
    const state = () => fake.stored[KEY] as TelegramState;
    return { poller, asked, handled, stopped, alarms, state, settle };
  };

  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const LONG_AGO = { updatedAt: Date.now() - 3_600_000 };

  it('asks on while messages come, with the next offset, then leaves it to the alarm', async () => {
    const { asked, handled, alarms } = await receive(LONG_AGO, [[message('a', { id: 4 })]]);
    expect(handled).toEqual([4]);
    expect(asked.map(a => [a.offset, a.timeout])).toEqual([
      [undefined, 0],
      [5, 25],
    ]);
    expect(alarms.size).toBe(1);
  });

  it('waits for a message only after a recent one, for a pairing code or for a task', async () => {
    const wait = async (...args: Parameters<typeof receive>) => (await receive(...args)).asked[0].timeout;
    expect(await wait(LONG_AGO, [])).toBe(0);
    expect(await wait({}, [])).toBe(25);
    const pairing = { code: 'x', expiresAt: Date.now() + 60_000 };
    expect(await wait({ ...LONG_AGO, owner: null, pairing }, [])).toBe(25);
    let turns = 3;
    const { asked } = await receive(LONG_AGO, [], () => turns-- > 0);
    expect(asked.length).toBeGreaterThan(1);
    expect(asked[0].timeout).toBe(25);
  });

  it('waits as long as a 429 says', async () => {
    const { poller, asked, settle } = await receive({}, [{ code: 429, retryAfter: 60 }]);
    poller.tick();
    await settle();
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    poller.tick();
    await settle();
    expect(asked).toHaveLength(2);
  });

  it('stops at a bad token at once, and at a conflict only when it lasts', async () => {
    const bad = await receive({}, [{ code: 401 }]);
    expect([bad.stopped, bad.state().problem, bad.alarms.size]).toEqual([['unauthorized'], 'unauthorized', 0]);
    const passing = await receive({}, [{ code: 409 }, { code: 409 }]);
    expect([passing.stopped, passing.alarms.size]).toEqual([[], 1]);
    const lasting = await receive({}, [{ code: 409 }, { code: 409 }, { code: 409 }]);
    expect([lasting.stopped, lasting.alarms.size]).toEqual([['conflict'], 0]);
  });

  it('looks again at the next alarm when Telegram is out of reach', async () => {
    const { poller, asked, stopped, settle } = await receive({}, [{ code: 502 }]);
    expect(asked).toHaveLength(1);
    poller.tick();
    await settle();
    expect(asked).toHaveLength(2);
    expect(stopped).toEqual([]);
  });
});
