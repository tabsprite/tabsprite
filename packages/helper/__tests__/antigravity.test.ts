import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { checkGoogleAuthorization, checkGoogleVerification, clientFrame } from '../../bridge-protocol/index.ts';
import { Antigravity, route } from '../antigravity.ts';

// Stands in for Google's program: signed in once `session` exists, and a sign-in creates it, fails or waits.
const AGY = `#!/bin/sh
# signed
[ -n "$GEMINI_API_KEY" ] && exit 9
case "$*" in
  --version) echo 1.2.3 ;;
  "login --status") [ -f "$HOME/session" ] || exit 1; echo "Signed in as someone@example.test (Google OAuth)." ;;
  login)
    echo x >> "$HOME/logins"
    address="https://accounts.google.com/o/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A5000%2Fauth%2Fcallback&response_type=code&state=s"
    [ -f "$HOME/elsewhere" ] && address="https://accounts.google.com.example.test/o/oauth2/auth?response_type=code"
    command -v open > "$HOME/open"
    printf 'Opening your browser\\n\\n  %s\\n\\nWaiting\\n' "$address"
    if [ -f "$HOME/verify" ]; then echo "Error: Verify your account to continue.Or try another. ($(cat "$HOME/verify"))" >&2; exit 1; fi
    [ -f "$HOME/refuse" ] && exit 1
    if [ -f "$HOME/wait" ]; then echo $$ > "$HOME/pid"; exec sleep 60; fi
    touch "$HOME/session" ;;
  logout) rm -f "$HOME/session" ;;
  "usage --json") cat "$HOME/usage" ;;
esac
`;
const signal = () => AbortSignal.timeout(20_000);
const MINE = 'a3bb189e-8bf9-4f5b-9c1e-1d2f3a4b5c6d';
const THEIRS = 'b3bb189e-8bf9-4f5b-9c1e-1d2f3a4b5c6d';

function fixture(t: TestContext, { program = AGY, corrupt = false } = {}) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'TabSprite agy 文-'));
  t.after(() => dir.remove());
  const home = join(dir.path, 'home');
  mkdirSync(home);
  writeFileSync(join(dir.path, 'antigravity'), program);
  execFileSync('/usr/bin/tar', ['-czf', join(dir.path, 'a.tar.gz'), '-C', dir.path, 'antigravity']);
  const archive = readFileSync(join(dir.path, 'a.tar.gz'));
  const manifest = {
    version: '1.2.3',
    url: 'https://storage.googleapis.com/antigravity-public/cli.tar.gz',
    sha512: createHash('sha512').update(archive).digest('hex'),
  };
  if (corrupt) archive[archive.length - 1] ^= 1;
  const requests: string[] = [];
  const agy = new Antigravity(home, {
    others: [join(home, 'other/agy')],
    verify: async path => readFileSync(path, 'utf8').includes('# signed'),
    request: async url => {
      requests.push(String(url));
      return String(url).endsWith('.json') ? Response.json(manifest) : new Response(archive);
    },
  });
  const bin = join(home, '.local/bin');
  const put = (path: string, text: string) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    chmodSync(path, 0o755);
  };
  return { agy, home, bin, target: join(bin, 'agy'), requests, manifest, put };
}

// Installing clears macOS's quarantine mark with a tool that only macOS has.
const macOnly = { skip: process.platform !== 'darwin' };

test('installs a verified agy once, then signs in without returning the account to an older extension', macOnly, async t => {
  const { agy, home, bin, requests } = fixture(t);
  assert.deepEqual(await agy.status(signal()), { installed: false });
  assert.deepEqual(await agy.install(signal()), { installed: true, version: '1.2.3', signedIn: false });
  assert.deepEqual(readdirSync(bin), ['agy']);
  assert.equal(requests.length, 2);
  await agy.install(signal());
  assert.equal(requests.length, 2);
  const signedIn = { installed: true, version: '1.2.3', signedIn: true };
  assert.deepEqual(await agy.signIn(signal()), signedIn);
  // An existing session is left alone.
  assert.deepEqual(await agy.signIn(signal()), signedIn);
  assert.equal(readFileSync(join(home, 'logins'), 'utf8'), 'x\n');
});

test('uses a copy from elsewhere, and keeps API keys in the environment from it', async t => {
  const { agy, home, target, requests, put } = fixture(t);
  put(join(home, 'other/agy'), AGY);
  process.env.GEMINI_API_KEY = 'x';
  t.after(() => delete process.env.GEMINI_API_KEY);
  assert.deepEqual(await agy.install(signal()), { installed: true, version: '1.2.3', signedIn: false });
  assert.equal(existsSync(target), false);
  assert.equal(requests.length, 0);
});

test('refuses a damaged or unsigned download and leaves nothing behind', async t => {
  for (const options of [{ corrupt: true }, { program: '#!/bin/sh\n' }]) {
    const { agy, bin } = fixture(t, options);
    await assert.rejects(agy.install(signal()), { code: 'forbidden' });
    assert.deepEqual(readdirSync(bin), []);
  }
});

test('never runs or replaces another program called agy, or downloads from another host', async t => {
  const { agy, target, requests, manifest, put } = fixture(t);
  put(target, 'something else');
  assert.deepEqual(await agy.status(signal()), { installed: false });
  await assert.rejects(agy.install(signal()), { code: 'forbidden' });
  assert.equal(readFileSync(target, 'utf8'), 'something else');
  assert.equal(requests.length, 0);
  const second = fixture(t);
  second.manifest.url = manifest.url.replace('googleapis.com', 'googleapis.com.example.test');
  await assert.rejects(second.agy.install(signal()));
  assert.equal(second.requests.length, 1);
});

test('reports a refused sign-in, and stops agy when the user cancels', async t => {
  const { agy, home, target, put } = fixture(t);
  await assert.rejects(agy.signIn(signal()), { code: 'unavailable' });
  put(target, AGY);
  writeFileSync(join(home, 'refuse'), '');
  await assert.rejects(agy.signIn(signal()), { code: 'auth_denied' });
  execFileSync('/bin/mv', [join(home, 'refuse'), join(home, 'wait')]);
  const controller = new AbortController();
  const pending = assert.rejects(agy.signIn(controller.signal), { name: 'AbortError' });
  const file = join(home, 'pid');
  while (!existsSync(file) || !readFileSync(file, 'utf8').trim()) await delay(20, undefined, { signal: signal() });
  controller.abort();
  await pending;
  const pid = Number(readFileSync(file, 'utf8'));
  const running = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 100 && running(); i++) await delay(20);
  assert.equal(running(), false);
});

test('takes no path, address or command from Chrome, and leaves the plan operations to their handler', async t => {
  const { agy } = fixture(t);
  const base = { type: 'request', requestId: 'a' };
  for (const method of ['antigravity.status', 'antigravity.install', 'antigravity.signIn', 'antigravity.signOut', 'antigravity.models', 'antigravity.usage']) {
    assert.equal(clientFrame.safeParse({ ...base, method, params: {} }).success, true);
    assert.equal(clientFrame.safeParse({ ...base, method, params: { profile: MINE } }).success, true);
    for (const params of [{ path: '/tmp/agy' }, { profile: '../x' }, { profile: '' }])
      assert.equal(clientFrame.safeParse({ ...base, method, params }).success, false);
  }
  const handle = route(agy, async op => op.method);
  const send = async () => {};
  const op = { type: 'request', requestId: 'a', params: {} } as const;
  const none = (async function* () {})();
  assert.equal(await handle({ ...op, method: 'auth.status' }, signal(), send, none), 'auth.status');
  assert.deepEqual(await handle({ ...op, method: 'antigravity.status' }, signal(), send, none), { installed: false });
});

test('reports what is left of the limits of Gemini models only', async t => {
  const { agy, home, target, put } = fixture(t);
  put(target, AGY);
  await assert.rejects(agy.usage(signal()), { code: 'auth_required' });
  writeFileSync(join(home, 'session'), '');
  const reset_time = '2026-12-24T22:16:29Z';
  const groups = [
    {
      name: 'Gemini Models',
      buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.23, reset_time },
        { id: 'gemini-5h', window: '5h', disabled: true, remaining_fraction: 1 },
        { id: 'gemini-monthly', window: 'monthly', remaining_fraction: 1 },
      ],
    },
    { name: 'Others', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time }] },
  ];
  writeFileSync(join(home, 'usage'), JSON.stringify({ command: { data: { groups } } }));
  assert.deepEqual(await agy.usage(signal()), {
    limits: [{ window: 'weekly', remaining: 0.23, resetsAt: reset_time }],
  });
  writeFileSync(join(home, 'usage'), 'no JSON');
  await assert.rejects(agy.usage(signal()));
});

test('keeps the sign-in of each Chrome profile apart from the others and from that of the user', async t => {
  const { agy, home, target, put } = fixture(t);
  put(target, AGY);
  const signedIn = async (profile?: string) => {
    const status = await agy.status(signal(), profile);
    return status.installed && status.signedIn;
  };
  const mine = { installed: true, version: '1.2.3', signedIn: true, account: 'someone@example.test' };
  assert.deepEqual(await agy.signIn(signal(), MINE), mine);
  assert.deepEqual([await signedIn(MINE), await signedIn(THEIRS), await signedIn()], [true, false, false]);
  const folder = join(home, 'Library/Application Support/TabSprite/Antigravity', MINE);
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  await agy.signIn(signal());
  await agy.signIn(signal(), THEIRS);
  assert.deepEqual(await agy.signOut(signal(), MINE), {
    installed: true,
    version: '1.2.3',
    signedIn: false,
  });
  assert.deepEqual([await signedIn(MINE), await signedIn(THEIRS), await signedIn()], [false, true, true]);
  // The user's own is not TabSprite's to end.
  await assert.rejects(agy.signOut(signal()), { code: 'invalid_request' });
  assert.equal(await signedIn(), true);
});

test('signs a Chrome profile in with a page of its own, and opens only the page of Google', async t => {
  const { agy, home, target, put } = fixture(t);
  put(target, AGY);
  const sent: string[][] = [];
  const send = async (...frame: string[]) => void sent.push(frame);
  assert.equal(((await agy.signIn(signal(), MINE, send)) as { signedIn: boolean }).signedIn, true);
  const page =
    'https://accounts.google.com/o/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A5000%2Fauth%2Fcallback&response_type=code&state=s';
  assert.deepEqual(sent, [['authorize', page]]);
  const folder = (profile: string) => join(home, 'Library/Application Support/TabSprite/Antigravity', profile);
  const opener = readFileSync(join(folder(MINE), 'open'), 'utf8').trim();
  assert.match(opener, /tabsprite-open-/);
  assert.equal(existsSync(opener), false);
  mkdirSync(folder(THEIRS));
  for (const file of ['elsewhere', 'wait']) writeFileSync(join(folder(THEIRS), file), '');
  await assert.rejects(agy.signIn(signal(), THEIRS, send), {
    code: 'upstream_error',
  });
  assert.equal(sent.length, 1);
});

test('opens the page on which Google wants the account verified, and no other', async t => {
  const { agy, home, target, put } = fixture(t);
  put(target, AGY);
  const sent: string[] = [];
  const send = async (_: string, address: string) => void sent.push(address);
  const folder = join(home, 'Library/Application Support/TabSprite/Antigravity', MINE);
  mkdirSync(folder, { recursive: true });
  const page = 'https://accounts.google.com/v3/signin/continue?plt=x-_1&continue=https://developers.google.com/a&authuser';
  writeFileSync(join(folder, 'verify'), page);
  await assert.rejects(agy.signIn(signal(), MINE, send), { code: 'verification_required' });
  assert.equal(sent.length, 2);
  assert.equal(sent[1], page);
  const other = page.replace('google.com', 'google.com.example.test');
  writeFileSync(join(folder, 'verify'), other);
  await assert.rejects(agy.signIn(signal(), MINE, send), { code: 'auth_denied' });
  assert.equal(sent.length, 3);
  for (const bad of [other, page.replace('https:', 'http:'), page.replace('/v3/signin/continue', '/Logout')])
    assert.equal(checkGoogleVerification(bad), false, bad);
});

test('accepts only an address of Google that answers to this computer', () => {
  const ok = 'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=';
  const local = encodeURIComponent('http://localhost:5000/auth/callback');
  assert.equal(checkGoogleAuthorization(ok + local), true);
  for (const bad of [
    ok + encodeURIComponent('https://example.test/auth/callback'),
    ok + encodeURIComponent('http://localhost:5000@example.test/'),
    ok + local + '&redirect_uri=' + encodeURIComponent('https://example.test/'),
    (ok + local).replace('google.com', 'google.com.example.test'),
    (ok + local).replace('https:', 'http:'),
    (ok + local).replace('=code', '=token'),
  ])
    assert.equal(checkGoogleAuthorization(bad), false, bad);
});
