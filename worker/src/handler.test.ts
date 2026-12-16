import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { handle, nonceOf } from './handler.ts';
import type { Claim, PairingStore, Service } from './handler.ts';

const SECRET = 'a'.repeat(64);
const NONCE = await nonceOf(SECRET);
const MANAGER = `1:${'M'.repeat(35)}`;
const realFetch = globalThis.fetch;
let calls: Array<{ method: string; params: Record<string, unknown> }>;
let refuse: string[];
let service: Service;

function store(): PairingStore {
  let claim: Claim | null = null;
  let used = false;
  return {
    used: async () => used,
    put: async given => {
      if (!used) claim = given;
      used = true;
    },
    take: async () => {
      const given = claim;
      claim = null;
      return given;
    },
  };
}

beforeEach(() => {
  calls = [];
  refuse = [];
  const stores = new Map<string, PairingStore>();
  service = {
    managerToken: MANAGER,
    webhookSecret: 'hook',
    pairing: nonce => {
      if (!stores.has(nonce)) stores.set(nonce, store());
      return stores.get(nonce)!;
    },
  };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const method = url.split('/').at(-1)!;
    calls.push({ method, params: JSON.parse(init.body as string) });
    if (refuse.includes(method)) return Response.json({ ok: false, error_code: 400, description: url });
    const results: Record<string, unknown> = { getMe: { username: 'ManagerBot' }, getManagedBotToken: '9:new' };
    return Response.json({ ok: true, result: results[method] ?? true });
  }) as typeof fetch;
});
afterEach(() => void (globalThis.fetch = realFetch));

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  handle(new Request(`https://w.test${path}`, { method: 'POST', body: JSON.stringify(body), headers }), service);
const hook = (username: string, secret = 'hook') =>
  post(
    '/telegram',
    {
      update_id: 1,
      managed_bot: {
        user: { id: 42, first_name: 'Sam', last_name: 'Lee', username: 'sam' },
        bot: { id: 9, first_name: 'T', username },
      },
    },
    { 'x-telegram-bot-api-secret-token': secret },
  );
const claim = (secret: unknown = SECRET) => post('/claim', { secret });

test('hands a new bot over once, to whoever has the secret', async () => {
  assert.equal((await claim()).status, 204);
  assert.equal((await hook(`tabsprite_${NONCE}_bot`)).status, 200);
  assert.equal((await claim('b'.repeat(64))).status, 204);
  const given = await claim();
  assert.deepEqual(await given.json(), {
    token: '9:new',
    bot: { id: 9, username: `tabsprite_${NONCE}_bot` },
    owner: { id: 42, name: 'Sam Lee', username: 'sam' },
  });
  assert.equal(given.headers.get('cache-control'), 'no-store');
  assert.equal((await claim()).status, 204);
  assert.deepEqual(calls.at(-1), {
    method: 'setManagedBotAccessSettings',
    params: { user_id: 9, is_access_restricted: true },
  });
});

test('does not give out a token that changed after the pairing', async () => {
  await hook(`tabsprite_${NONCE}_bot`);
  await claim();
  calls = [];
  await hook(`tabsprite_${NONCE}_bot`);
  assert.equal((await claim()).status, 204);
  assert.deepEqual(calls, []);
});

test('knows only Telegram by its secret', async () => {
  assert.equal((await hook(`tabsprite_${NONCE}_bot`, 'guess')).status, 403);
  assert.equal((await hook(`tabsprite_${NONCE}_bot`, '')).status, 403);
  service.webhookSecret = '';
  assert.equal((await hook(`tabsprite_${NONCE}_bot`, '')).status, 403);
  assert.deepEqual(calls, []);
});

test('leaves bots with another username, and other updates, alone', async () => {
  assert.equal((await hook('my_own_bot')).status, 200);
  assert.equal((await post('/telegram', { update_id: 1 }, { 'x-telegram-bot-api-secret-token': 'hook' })).status, 200);
  assert.deepEqual(calls, []);
});

test('asks Telegram to try again when the token could not be had, without a word about why', async () => {
  refuse = ['getManagedBotToken'];
  const failed = await hook(`tabsprite_${NONCE}_bot`);
  assert.equal(failed.status, 502);
  assert.equal(await failed.text(), '');
  refuse = ['setManagedBotAccessSettings'];
  assert.equal((await hook(`tabsprite_${NONCE}_bot`)).status, 200);
  assert.equal((await claim()).status, 200);
});

test('refuses what is not a secret, and other requests', async () => {
  for (const secret of [undefined, 5, '', NONCE, 'A'.repeat(64), 'a'.repeat(65)])
    assert.equal((await claim(secret === undefined ? null : secret)).status, 400);
  assert.equal((await handle(new Request('https://w.test/claim'), service)).status, 404);
  assert.equal((await handle(new Request('https://w.test/'), service)).status, 404);
});

test('names the manager bot, and asks Telegram for it once', async () => {
  for (let i = 0; i < 2; i++) {
    const answer = await handle(new Request('https://w.test/manager'), service);
    assert.deepEqual(await answer.json(), { username: 'ManagerBot' });
  }
  assert.equal(calls.length, 1);
});
