import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { MAX_REPLY, MAX_REQUEST, clientFrame, helperFrame, checkAuthorization } from '../../bridge-protocol/index.ts';
import type { HelperFrame } from '../../bridge-protocol/index.ts';
import { serve } from '../port.ts';
import { encode, frames, pieces } from '../framing.ts';
import metadata from '../../package.json' with { type: 'json' };

function native(bytes: Buffer) {
  return Buffer.concat([Buffer.from(new Uint32Array([bytes.length]).buffer), bytes]);
}
const packet = (value: unknown) => native(Buffer.from(JSON.stringify(value)));
const hello = { type: 'hello', requestId: 'h', protocol: 1, extensionVersion: '1', capabilities: ['auth.status'] };
const status = { type: 'request', requestId: 's', method: 'auth.status', params: {} };
test('decodes split headers, split Unicode and back-to-back frames', async () => {
  const bytes = Buffer.concat([packet({ value: '🌊' }), packet(hello)]);
  const chunks = Array.from(bytes.slice(0, -6), byte => Buffer.from([byte]));
  chunks.push(bytes.subarray(-6));
  assert.deepEqual(await Array.fromAsync(frames(PassThrough.from(chunks))), [{ value: '🌊' }, hello]);
});
test('rejects invalid sizes, UTF-8 and truncated input', async () => {
  for (const bad of [
    Buffer.alloc(4),
    Buffer.from(new Uint32Array([MAX_REQUEST + 1]).buffer),
    native(Buffer.from([34, 255, 34])),
    packet(hello).subarray(0, 6),
    Buffer.alloc(3),
  ])
    await assert.rejects(Array.fromAsync(frames(PassThrough.from([bad]))));
});
test('splits by escaped envelope size without corrupting Unicode', () => {
  const value = '🌊"\n'.repeat(MAX_REPLY / 4);
  const blocks = [...pieces(value)];
  assert.ok(blocks.length > 1);
  assert.equal(blocks.join(''), value);
  for (const data of blocks) {
    assert.ok(data.isWellFormed());
    assert.ok(
      encode({ type: 'stream-chunk', channel: 'result', requestId: 'a'.repeat(64), seq: 1, data }).length <=
        MAX_REPLY + 4,
    );
  }
});
test('rejects unexpected fields, wrong channels and forged authorization origins', () => {
  for (const params of [{ token: 'no' }, { url: 'https://example.test' }, { headers: {} }, { accountRef: 'bad id' }])
    assert.equal(clientFrame.safeParse({ ...status, params }).success, false);
  assert.equal(
    helperFrame.safeParse({ type: 'stream-chunk', seq: 1, data: 'x', requestId: 'a', channel: 'http' }).success,
    false,
  );
  assert.equal(checkAuthorization('https://auth.openai.com.evil.test/api/accounts/authorize', false), false);
});
test('requires handshake and negotiated method, cancels only its matching request', async () => {
  const input = new PassThrough({ objectMode: true });
  const output: HelperFrame[] = [];
  const complete = Promise.withResolvers<void>();
  const done = serve(
    input,
    async f => {
      output.push(f);
      if (output.length === 5) complete.resolve();
    },
    async (op, signal) => {
      if (op.requestId === 's') await once(signal, 'abort');
      return { signedIn: false };
    },
  );
  input.write(hello);
  input.write({ ...status, requestId: 'u', method: 'auth.signIn' });
  input.write(status);
  input.write({ ...status, requestId: 'b' });
  input.write({ type: 'cancel', requestId: 's' });
  await complete.promise;
  input.end();
  await done;
  assert.deepEqual(
    output.filter(f => f.requestId === 's'),
    [{ type: 'error', requestId: 's', code: 'cancelled' }],
  );
  assert.deepEqual(
    output.filter(f => f.requestId === 'u'),
    [{ type: 'error', requestId: 'u', code: 'unsupported_capability' }],
  );
  assert.deepEqual(
    output.filter(f => f.requestId === 'b').map(f => f.type),
    ['stream-chunk', 'stream-end'],
  );
});
test('mismatch, missing handshake and duplicate ID cannot invoke another operation', async () => {
  for (const packets of [[status], [{ ...hello, protocol: 2 }, status], [hello, { ...status, requestId: 'h' }]]) {
    let calls = 0;
    await serve(
      PassThrough.from(packets),
      async () => {},
      async () => ++calls,
    );
    assert.equal(calls, 0);
  }
});
const packagePath = resolve('dist/tabsprite-helper');
test(
  'installed macOS helper survives upgrade, enforces its exact caller and answers over stdio without credentials',
  {
    skip: !existsSync(packagePath),
    timeout: 30000,
  },
  async t => {
    const home = mkdtempDisposableSync(join(tmpdir(), 'tabsprite-home-'));
    t.after(() => home.remove());
    const env = { HOME: home.path, LANG: 'en_US.UTF-8' };
    const id = 'a'.repeat(32);
    const origin = 'chrome-extension://' + id + '/';
    const run = (action: string) => execFileSync(packagePath, [action, id], { env, stdio: 'pipe', timeout: 10000 });
    const registration = join(
      home.path,
      'Library',
      'Application Support',
      'Google',
      'Chrome',
      'NativeMessagingHosts',
      'com.tabsprite.chatgpt.json',
    );
    run('--install');
    run('--install');
    run('--check');
    const binary = JSON.parse(readFileSync(registration, 'utf8')).path;
    assert.equal(
      binary,
      join(home.path, 'Library', 'Application Support', 'TabSprite', 'Helper', 'tabsprite-helper'),
    );
    const other = origin.replace(/[a-p](?=\/$)/, letter => (letter === 'a' ? 'b' : 'a'));
    assert.notEqual(other, origin);
    const refused = spawn(binary, [other], { env });
    refused.stdin.end();
    assert.equal((await once(refused, 'close'))[0], 1);
    const child = spawn(binary, [origin], { env });
    const exit = once(child, 'close');
    const replies: unknown[] = [];
    child.stdin.write(Buffer.concat([packet(hello), packet(status)]));
    for await (const frame of frames(child.stdout)) {
      replies.push(helperFrame.parse(frame));
      if (replies.length === 3) child.stdin.end();
    }
    assert.equal((await exit)[0], 0);
    assert.equal((replies[0] as { helperVersion: string }).helperVersion, metadata.version);
    assert.deepEqual(replies.slice(1), [
      { type: 'stream-chunk', requestId: 's', channel: 'result', seq: 0, data: '{"signedIn":false}' },
      { type: 'stream-end', requestId: 's', count: 1 },
    ]);
    run('--uninstall');
    assert.equal(existsSync(binary), false);
    assert.equal(existsSync(registration), false);
  },
);
