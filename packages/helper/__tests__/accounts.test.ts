import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { Accounts } from '../accounts.ts';
import { Vault } from '../storage.ts';
import { TOKEN, REVOKE, authorize, validateIdentity } from '../oauth.ts';
import { DIRECT, checkAuthorization } from '../../bridge-protocol/index.ts';

const signal = () => AbortSignal.timeout(10_000);
const vault = async () => new Vault(await mkdtemp(join(tmpdir(), 'tabsprite-test-')));
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const as64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const keys = async () => Response.json({ keys: [{ kid: 'k', ...publicKey.export({ format: 'jwk' }) }] });
const claims = {
  iss: 'https://auth.openai.com',
  aud: 'oaiapp_test',
  nonce: 'test',
  sub: 'subject',
  exp: Date.now() / 1000 + 600,
};
function jwt(extra: Record<string, unknown>) {
  const input = as64({ alg: 'RS256', kid: 'k' }) + '.' + as64({ ...claims, ...extra });
  return input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
}
test('validates signature, issuer, client, nonce and expiry', async () => {
  for (const invalid of [{ iss: 'wrong' }, { aud: 'wrong' }, { exp: 1 }, { nonce: 'wrong' }]) {
    await assert.rejects(validateIdentity(keys, jwt(invalid), claims.aud, 'test', signal()));
  }
  await assert.rejects(validateIdentity(keys, jwt({}) + 'a', claims.aud, 'test', signal()));
});
test('accepts a single audience as an array and a clock slightly behind, but no other audience', async () => {
  const soon = Date.now() / 1000 + 5;
  assert.deepEqual(
    await validateIdentity(keys, jwt({ aud: [claims.aud], nbf: soon }), claims.aud, 'test', signal()),
    { sub: 'subject', email: undefined },
  );
  // One that is no address is left out, and does not stop the sign-in.
  for (const [email, kept] of [['me@example.test', 'me@example.test'], ['<b>me</b>', undefined], [7, undefined]])
    assert.equal((await validateIdentity(keys, jwt({ email }), claims.aud, 'test', signal())).email, kept);
  for (const invalid of [{ aud: ['wrong'] }, { aud: [claims.aud, 'other'] }, { aud: [] }, { nbf: soon + 600 }]) {
    await assert.rejects(validateIdentity(keys, jwt(invalid), claims.aud, 'test', signal()));
  }
});
test('real loopback and stubbed OpenAI complete registration, check grant, reauthorize and sign out', async () => {
  const store = await vault();
  let returning = false;
  let url: URL;
  const accounts = new Accounts(store, async (input, init) => {
    assert.equal(init?.redirect, 'error');
    if (input === REVOKE) return new Response('', { status: 503 });
    if (input !== TOKEN) {
      assert.equal(input, 'https://auth.openai.com/.well-known/jwks.json');
      return keys();
    }
    const body = init.body as URLSearchParams;
    assert.equal(body.get('client_id'), claims.aud);
    assert.equal(body.get('redirect_uri'), url.searchParams.get('redirect_uri'));
    assert.equal(
      createHash('sha256').update(body.get('code_verifier')!).digest('base64url'),
      url.searchParams.get('code_challenge'),
    );
    return Response.json({
      access_token: 'private-access',
      refresh_token: 'private-refresh',
      expires_in: 3600,
      token_type: 'Bearer',
      id_token: jwt({ nonce: url.searchParams.get('nonce'), ...(returning ? { email: 'me@example.test' } : {}) }),
      scope: returning ? DIRECT : 'openid',
    });
  });
  const send = async (_channel: string, value: string) => {
    assert.ok(checkAuthorization(value, returning));
    assert.ok(!checkAuthorization(value + '&nonce=other', returning));
    assert.ok(!checkAuthorization(value + '&id_token_hint=no', returning));
    url = new URL(value);
    const q = url.searchParams;
    assert.equal(q.get('client_id'), returning ? claims.aud : 'dynamic_agent_client');
    const callback = new URL(q.get('redirect_uri')!);
    callback.searchParams.set('state', 'wrong');
    assert.equal((await fetch(callback)).status, 400);
    callback.searchParams.set('state', q.get('state')!);
    if (!returning) callback.searchParams.set('client_id', claims.aud);
    callback.searchParams.set('code', 'local-fixture');
    assert.equal((await fetch(callback)).status, 200);
  };
  const account = await accounts.signIn(undefined, signal(), send);
  const ref = account.accountRef;
  assert.deepEqual(account, { accountRef: ref, accountLabel: 'ChatGPT 1', canInfer: false });
  await assert.rejects(accounts.access(ref, signal()), { code: 'grant_missing' });
  returning = true;
  const named = { ...account, accountLabel: 'me@example.test', canInfer: true };
  assert.deepEqual(await accounts.signIn(ref, signal(), send), named);
  assert.deepEqual(await accounts.status(ref, signal()), { signedIn: true, ...named });
  assert.equal(await accounts.access(ref, signal()), 'private-access');
  await assert.rejects(accounts.access('different', signal()), { code: 'account_mismatch' });
  assert.deepEqual(await accounts.signOut(ref, signal()), { revocationConfirmed: false });
  assert.deepEqual(await accounts.status(undefined, signal()), { signedIn: false });
  const file = join(store.directory, 'accounts.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(file, 'utf8'), /private-access|private-refresh|me@example/);
});

test('a sign-in that fails after consent keeps its registration for one retry', async () => {
  const store = await vault();
  const accounts = new Accounts(store, async () => {
    throw new TypeError('fetch failed');
  });
  const clients: (string | null)[] = [];
  const attempt = (finish: boolean) =>
    accounts.signIn(undefined, AbortSignal.timeout(finish ? 5000 : 200), async (_, value) => {
      const q = new URL(value).searchParams;
      clients.push(q.get('client_id'));
      assert.ok(checkAuthorization(value, clients.at(-1) === claims.aud));
      if (!finish) return;
      const callback = new URL(q.get('redirect_uri')!);
      callback.searchParams.set('state', q.get('state')!);
      callback.searchParams.set('client_id', claims.aud);
      callback.searchParams.set('code', 'local-fixture');
      assert.equal((await fetch(callback)).status, 200);
    });
  await assert.rejects(attempt(true), TypeError);
  await assert.rejects(attempt(true), TypeError);
  // The page never came back: the registration may be the reason, so it is not used again.
  await assert.rejects(attempt(false));
  await assert.rejects(attempt(false));
  assert.deepEqual(clients, ['dynamic_agent_client', claims.aud, claims.aud, 'dynamic_agent_client']);
});

test('a cancelled sign-in and a declined consent both close the callback listener', async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    let callback!: URL;
    const pending = authorize('test', undefined, controller.signal, async (_, value) => {
      const q = new URL(value).searchParams;
      callback = new URL(q.get('redirect_uri')!);
      callback.searchParams.set('state', q.get('state')!);
      callback.searchParams.set('error', 'access_denied');
      if (cancel) controller.abort();
      else assert.equal((await fetch(callback)).status, 400);
    });
    await assert.rejects(pending, cancel ? { name: 'AbortError' } : { code: 'auth_denied' });
    await assert.rejects(fetch(callback));
  }
});

async function expired() {
  const store = await vault();
  await store.locked(signal(), async (s, save) => {
    s.accounts.push({
      client: claims.aud,
      subject: 'subject',
      accountRef: 'acct',
      session: { access: 'old', refresh: 'single-use', expires: 0, canInfer: true },
    });
    await save();
  });
  return store;
}
test('two independent processes use a single rotating refresh token once', async () => {
  const store = await expired();
  const run = () => promisify(execFile)(process.execPath, [join(import.meta.dirname, 'rotate.ts'), store.directory]);
  await Promise.all([run(), run()]);
  assert.equal(await readFile(join(store.directory, 'calls'), 'utf8'), '1');
  const record = await readFile(join(store.directory, 'accounts.json'), 'utf8');
  assert.match(record, /replacement/);
  assert.doesNotMatch(record, /single-use/);
});
test('terminal refresh errors clear the grant and keep registration for recovery', async () => {
  const store = await expired();
  const accounts = new Accounts(store, async () => Response.json({ error: 'refresh_token_reused' }, { status: 400 }));
  await assert.rejects(accounts.access('acct', signal()), { code: 'auth_required' });
  const record = await readFile(join(store.directory, 'accounts.json'), 'utf8');
  assert.match(record, /oaiapp_test/);
  assert.doesNotMatch(record, /single-use/);
});
test('a refresh that fails offline keeps the session for the next try', async () => {
  const store = await expired();
  const offline = new Accounts(store, async () => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(offline.access('acct', signal()), { code: 'unavailable' });
  assert.equal((await offline.status('acct', signal())).signedIn, true);
  const online = new Accounts(store, async () =>
    Response.json({ access_token: 'new', refresh_token: 'next', expires_in: 3600, token_type: 'Bearer' }),
  );
  assert.equal(await online.access('acct', signal()), 'new');
});
test('each profile keeps its own account: signing in or out of one leaves the others alone', async () => {
  const store = await expired();
  await store.locked(signal(), async (s, save) => {
    const session = {
      access: 'theirs',
      refresh: 'r',
      expires: Date.now() + 3_600_000,
      canInfer: true,
    };
    s.accounts.push({
      client: 'oaiapp_other',
      subject: 'other',
      accountRef: 'other',
      session,
    });
    // As helper 0.1.0 left it, which let only this one work.
    s.active = 'acct';
    await save();
  });
  const accounts = new Accounts(store, async () => new Response('', { status: 200 }));
  assert.deepEqual(await accounts.status(undefined, signal()), {
    signedIn: false,
  });
  assert.equal(await accounts.access('other', signal()), 'theirs');
  assert.deepEqual(await accounts.signOut('acct', signal()), {
    revocationConfirmed: true,
  });
  await assert.rejects(accounts.access('acct', signal()), {
    code: 'auth_required',
  });
  assert.equal(await accounts.access('other', signal()), 'theirs');
  assert.equal((await accounts.status('other', signal())).signedIn, true);
});
