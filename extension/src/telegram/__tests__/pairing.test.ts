import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubEnv('VITE_PAIRING_URL', 'https://pair.test'));
import { claimed, dropQr, nonceOf, pollQr, readClaim, startQr } from '../pairing';
import { TOKEN } from './fakes';

const CLAIM = {
  token: TOKEN,
  bot: { id: 123456, username: 'tabsprite_x_bot' },
  owner: { id: 42, name: 'Sam Lee', username: 'sam' },
};
let session: Record<string, unknown>;
let answers: Array<() => Response | Promise<Response>>;
const asked: Array<{ url: string; body?: { secret: string } }> = [];

beforeEach(() => {
  session = {};
  answers = [];
  asked.length = 0;
  vi.stubGlobal('chrome', {
    storage: {
      session: {
        get: async (key: string) => (key in session ? { [key]: structuredClone(session[key]) } : {}),
        set: async (items: object) => void Object.assign(session, structuredClone(items)),
        remove: async (key: string) => void delete session[key],
      },
    },
  });
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    asked.push({ url: String(url), ...(init.body ? { body: JSON.parse(init.body as string) } : {}) });
    if (url.pathname === '/manager') return Response.json({ username: 'ManagerBot' });
    return (answers.shift() ?? (() => new Response(null, { status: 204 })))();
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('the QR code', () => {
  it('has the hash of a secret that only the service is told', async () => {
    const qr = await startQr();
    const nonce = /^https:\/\/t\.me\/newbot\/ManagerBot\/tabsprite_([0-9a-f]{16})_bot\?name=TabSprite$/.exec(
      qr.link,
    )![1];
    expect(`tabsprite_${nonce}_bot`.length).toBeLessThanOrEqual(32);
    await pollQr();
    const { url, body } = asked.at(-1)!;
    expect(url).toBe('https://pair.test/claim');
    expect(body!.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(await nonceOf(body!.secret)).toBe(nonce);
    expect(JSON.stringify(qr)).not.toContain(body!.secret);
    expect((await startQr()).link).not.toBe(qr.link);
  });

  it('names who scanned it, and keeps the token from the page', async () => {
    await startQr();
    expect((await pollQr())?.found).toBeUndefined();
    answers = [() => Response.json(CLAIM)];
    const view = await pollQr();
    expect(view?.found).toEqual({ owner: 'Sam Lee (@sam)', bot: 'tabsprite_x_bot' });
    expect(JSON.stringify(view)).not.toContain(TOKEN);
    // The service gives it out once: it is kept here until the user decides.
    const before = asked.length;
    expect(await pollQr(Date.now() + 3_600_000)).toEqual(view);
    expect(asked).toHaveLength(before);
    expect((await claimed())?.token).toBe(TOKEN);
    await dropQr();
    expect(await claimed()).toBeNull();
  });

  it('survives a service out of reach, and ends after ten minutes', async () => {
    const { link } = await startQr();
    answers = [() => Promise.reject(new Error('offline')), () => new Response('x', { status: 502 })];
    expect((await pollQr())?.link).toBe(link);
    expect((await pollQr())?.link).toBe(link);
    expect(await pollQr(Date.now() + 10 * 60_000)).toBeUndefined();
    expect(await pollQr()).toBeUndefined();
  });

  it('does not bring back one that was cancelled while the service was asked', async () => {
    await startQr();
    answers = [
      async () => {
        await dropQr();
        return Response.json(CLAIM);
      },
    ];
    expect(await pollQr()).toBeUndefined();
    expect(await claimed()).toBeNull();
  });
});

it('takes only a whole claim whose token is of the named bot', () => {
  expect(readClaim(CLAIM)).toEqual(CLAIM);
  expect(readClaim({ ...CLAIM, owner: { id: 42, name: 'Sam' } })?.owner.username).toBeUndefined();
  for (const wrong of [
    null,
    {},
    { ...CLAIM, token: 'x' },
    { ...CLAIM, bot: { ...CLAIM.bot, id: 5 } },
    { ...CLAIM, bot: { ...CLAIM.bot, username: 'a/b?c' } },
    { ...CLAIM, owner: { id: '42', name: 'Sam' } },
    { ...CLAIM, owner: { id: 42 } },
  ])
    expect(readClaim(wrong)).toBeNull();
});
