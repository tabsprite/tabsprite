// Invoked from Terminal only. Chrome never supplies a path or an installer operation.
import {
  chmodSync,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { HOST } from '../../packages/bridge-protocol/index.ts';

const filename = HOST + '.json';
const executable = 'tabsprite-host';
export const actions = ['--install', '--check', '--uninstall'] as const;
type Action = (typeof actions)[number];
type Failure = 'usage' | 'conflict' | 'missing' | 'signature';

export class InstallerError extends Error {
  readonly reason: Failure;
  constructor(reason: Failure) {
    super(reason);
    this.reason = reason;
  }
}

export function manifest(path: string, id: string) {
  if (!isAbsolute(path) || !/^[a-p]{32}$/.test(id)) throw new InstallerError('usage');
  return (
    JSON.stringify(
      {
        name: HOST,
        description: 'TabSprite ChatGPT host',
        path,
        type: 'stdio',
        allowed_origins: ['chrome-extension://' + id + '/'],
      },
      null,
      2,
    ) + '\n'
  );
}

// Inspect one component at a time. Never follow a symlink or chmod a user's existing directory.
function present(path: string, directory = false) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  if (info.uid !== process.getuid?.() || info.mode & 0o022 || !(directory ? info.isDirectory() : info.isFile()))
    throw new InstallerError('conflict');
  return true;
}

function ensure(root: string, components: string[], create: boolean) {
  let path = root;
  for (const name of components) {
    path = join(path, name);
    if (!present(path, true) && create) mkdirSync(path, { mode: 0o700 });
  }
  return path;
}

function matches(path: string, expected: string) {
  if (!present(path)) return false;
  if (lstatSync(path).size !== Buffer.byteLength(expected) || readFileSync(path, 'utf8') !== expected)
    throw new InstallerError('conflict');
  return true;
}

interface Environment {
  home: string;
  source: string;
  verify: (binary: string) => boolean;
}

export function manage(action: Action, id: string, { home, source, verify }: Environment) {
  const install = action === '--install';
  if (!actions.includes(action) || !/^[a-p]{32}$/.test(id) || !isAbsolute(home)) throw new InstallerError('usage');
  const support = ensure(home, ['Library', 'Application Support'], install);
  const hosts = ensure(support, ['Google', 'Chrome', 'NativeMessagingHosts'], install);
  const registration = join(hosts, filename);
  const directory = join(support, 'TabSprite', 'NativeHost');
  const path = join(directory, executable);
  const expected = manifest(path, id);
  const registered = matches(registration, expected);
  ensure(support, ['TabSprite', 'NativeHost'], install);
  const sidecar = join(directory, filename);
  const managed = matches(sidecar, expected);
  const installed = present(path);
  if (!managed && installed) throw new InstallerError('conflict');

  if (action === '--check') {
    if (!registered || !managed || !installed) throw new InstallerError('missing');
    if (!(lstatSync(path).mode & 0o100) || !verify(path)) throw new InstallerError('signature');
    return 'checked';
  }
  if (action === '--uninstall') {
    // Unregister first. Keep the separate ChatGPT account store and any unrelated files.
    if (registered) unlinkSync(registration);
    if (installed) unlinkSync(path);
    if (managed) unlinkSync(sidecar);
    return 'removed';
  }

  // Stage on the destination volume. Existing Chrome launches see either complete
  // executable. The registration and caller restriction stay unchanged on upgrade.
  const stage = mkdtempSync(join(directory, '.install-'));
  const candidate = join(stage, executable);
  const config = join(stage, filename);
  const chrome = join(stage, 'registration.json');
  try {
    copyFileSync(source, candidate);
    chmodSync(candidate, 0o700);
    if (!verify(candidate)) throw new InstallerError('signature');
    writeFileSync(config, expected, { mode: 0o600, flag: 'wx' });
    writeFileSync(chrome, expected, { mode: 0o600, flag: 'wx' });
    // Exclusive links keep a concurrent first install from replacing a different ID.
    if (!managed) linkSync(config, sidecar);
    if (installed) renameSync(candidate, path);
    else linkSync(candidate, path);
    if (!registered) linkSync(chrome, registration);
    return installed ? 'updated' : 'installed';
  } finally {
    for (const file of [candidate, config, chrome]) {
      if (lstatSync(file, { throwIfNoEntry: false })) unlinkSync(file);
    }
    rmdirSync(stage);
  }
}
