import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { manage } from '../../../installers/macos/installer.mts';

const id = 'a'.repeat(32);
const other = 'b'.repeat(32);
const name = 'com.tabsprite.chatgpt.json';

function fixture(t: TestContext) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'TabSprite test 文-'));
  t.after(() => dir.remove());
  const home = dir.path;
  const source = join(home, 'test-helper');
  const support = join(home, 'Library', 'Application Support');
  const credentials = join(support, 'TabSprite', 'ChatGPT');
  const folder = join(support, 'TabSprite', 'Helper');
  const binary = join(folder, 'tabsprite-helper');
  const hosts = join(support, 'Google', 'Chrome', 'NativeMessagingHosts');
  const registration = join(hosts, name);
  const env = { home, source, verify: (path: string) => readFileSync(path, 'utf8').startsWith('signed:') };
  writeFileSync(source, 'signed:v1');
  return { env, credentials, folder, binary, hosts, registration };
}

test('installs one exact origin, updates atomically and uninstalls without touching accounts or unrelated files', t => {
  const { env, credentials, folder, binary, hosts, registration } = fixture(t);
  mkdirSync(credentials, { recursive: true, mode: 0o700 });
  const account = join(credentials, 'accounts.json');
  writeFileSync(account, 'untouched', { mode: 0o600 });
  assert.throws(() => manage('--check', id, env), { reason: 'missing' });
  assert.equal(existsSync(hosts), false);
  assert.equal(manage('--install', id, env), 'installed');
  assert.equal(manage('--check', id, env), 'checked');
  assert.equal(statSync(registration).mode & 0o777, 0o600);
  assert.equal(statSync(binary).mode & 0o777, 0o700);
  const helper = JSON.parse(readFileSync(registration, 'utf8'));
  assert.equal(helper.path, binary);
  assert.equal(helper.name, 'com.tabsprite.chatgpt');
  assert.equal(helper.type, 'stdio');
  assert.deepEqual(helper.allowed_origins, ['chrome-extension://' + id + '/']);
  assert.deepEqual(readFileSync(join(folder, name)), readFileSync(registration));
  const original = statSync(binary);
  const chrome = statSync(registration);
  writeFileSync(env.source, 'signed:v2');
  assert.equal(manage('--install', id, env), 'updated');
  assert.equal(readFileSync(binary, 'utf8'), 'signed:v2');
  assert.notEqual(statSync(binary).ino, original.ino);
  assert.equal(statSync(registration).ino, chrome.ino);
  writeFileSync(join(folder, 'notes'), 'local');
  writeFileSync(join(hosts, 'other.json'), 'unrelated');
  assert.equal(manage('--uninstall', id, env), 'removed');
  assert.equal(manage('--uninstall', id, env), 'removed');
  assert.deepEqual(readdirSync(folder), ['notes']);
  assert.deepEqual(readdirSync(hosts), ['other.json']);
  assert.equal(readFileSync(account, 'utf8'), 'untouched');
});

test('signature failure preserves the working helper and registration and removes staging files', t => {
  const { env, binary, folder, registration } = fixture(t);
  manage('--install', id, env);
  const before = readFileSync(registration);
  writeFileSync(env.source, 'invalid');
  assert.throws(() => manage('--install', id, env), { reason: 'signature' });
  assert.equal(readFileSync(binary, 'utf8'), 'signed:v1');
  assert.deepEqual(readFileSync(registration), before);
  assert.deepEqual(readdirSync(folder).sort(), [name, 'tabsprite-helper']);
  assert.equal(manage('--check', id, env), 'checked');
});

test('rejects malformed IDs and refuses to replace or remove another registration', t => {
  const { env, registration, hosts } = fixture(t);
  for (const invalid of ['', id + 'a', 'z'.repeat(32), id + '/..', '*']) {
    assert.throws(() => manage('--install', invalid, env), { reason: 'usage' });
  }
  assert.equal(existsSync(hosts), false);
  manage('--install', id, env);
  writeFileSync(registration, 'manual installation');
  for (const action of ['--check', '--install', '--uninstall'] as const)
    assert.throws(() => manage(action, id, env), { reason: 'conflict' });
  assert.equal(readFileSync(registration, 'utf8'), 'manual installation');
});

test('serves several extension IDs, and stays until the last one is removed', t => {
  const { env, binary, folder, hosts, registration } = fixture(t);
  const origins = () => JSON.parse(readFileSync(registration, 'utf8')).allowed_origins;
  manage('--install', id, env);
  assert.throws(() => manage('--check', other, env), { reason: 'missing' });
  assert.equal(manage('--uninstall', other, env), 'removed');
  assert.equal(manage('--check', id, env), 'checked');
  assert.equal(manage('--install', other, env), 'updated');
  assert.deepEqual(origins(), ['chrome-extension://' + id + '/', 'chrome-extension://' + other + '/']);
  assert.deepEqual(readFileSync(join(folder, name)), readFileSync(registration));
  assert.equal(manage('--check', id, env), 'checked');
  assert.equal(manage('--check', other, env), 'checked');
  assert.equal(manage('--uninstall', id, env), 'removed');
  assert.deepEqual(origins(), ['chrome-extension://' + other + '/']);
  assert.equal(existsSync(binary), true);
  writeFileSync(join(folder, 'THIRD_PARTY_LICENSES.txt'), 'texts');
  assert.equal(manage('--uninstall', other, env), 'removed');
  assert.deepEqual([...readdirSync(folder), ...readdirSync(hosts)], []);
});

test('repairs a missing registration but refuses symbolic links and unmanaged executables', t => {
  const { env, registration, binary, folder, hosts } = fixture(t);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(hosts), { recursive: true, mode: 0o700 });
  symlinkSync(env.home, hosts, 'dir');
  assert.throws(() => manage('--install', id, env), { reason: 'conflict' });
  unlinkSync(hosts);
  writeFileSync(binary, 'unmanaged');
  assert.throws(() => manage('--install', id, env), { reason: 'conflict' });
  assert.equal(readFileSync(binary, 'utf8'), 'unmanaged');
  unlinkSync(binary);
  manage('--install', id, env);
  unlinkSync(registration);
  assert.equal(manage('--install', id, env), 'updated');
  assert.equal(manage('--check', id, env), 'checked');
  unlinkSync(registration);
  symlinkSync(env.source, registration);
  assert.throws(() => manage('--uninstall', id, env), { reason: 'conflict' });
  assert.equal(readFileSync(env.source, 'utf8'), 'signed:v1');
});
