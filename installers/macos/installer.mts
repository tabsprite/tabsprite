// Invoked from the macOS package or Terminal only. Chrome never supplies a path or an installer operation.
import {
  chmodSync,
  copyFileSync,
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
import { HELPER_ID } from '../../packages/bridge-protocol/index.ts';

const filename = HELPER_ID + '.json';
const executable = 'tabsprite-helper';
// Copied here by the package, which embeds Node and other projects' code.
const licences = 'THIRD_PARTY_LICENSES.txt';
const valid = (id: string) => /^[a-p]{32}$/.test(id);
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

export function manifest(path: string, ids: string[]) {
  if (!isAbsolute(path) || !ids.length || !ids.every(valid)) throw new InstallerError('usage');
  return (
    JSON.stringify(
      {
        name: HELPER_ID,
        description: 'TabSprite Helper',
        path,
        type: 'stdio',
        allowed_origins: ids.map(id => 'chrome-extension://' + id + '/'),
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

// The extension IDs in a manifest of ours. Anything this installer would not have written is left alone.
function registered(file: string, path: string): string[] {
  if (!present(file)) return [];
  try {
    const text = readFileSync(file, 'utf8');
    const ids = JSON.parse(text).allowed_origins.map((origin: string) => origin.slice(19, -1));
    if (text === manifest(path, ids)) return ids;
  } catch {
    // Not ours either.
  }
  throw new InstallerError('conflict');
}

interface Environment {
  home: string;
  source: string;
  verify: (binary: string) => boolean;
}

export function manage(action: Action, id: string, { home, source, verify }: Environment) {
  const install = action === '--install';
  if (!actions.includes(action) || !valid(id) || !isAbsolute(home)) throw new InstallerError('usage');
  const support = ensure(home, ['Library', 'Application Support'], install);
  const hosts = ensure(support, ['Google', 'Chrome', 'NativeMessagingHosts'], install);
  const directory = join(support, 'TabSprite', 'Helper');
  const path = join(directory, executable);
  const registration = join(hosts, filename);
  const inChrome = registered(registration, path);
  ensure(support, ['TabSprite', 'Helper'], install);
  const sidecar = join(directory, filename);
  const managed = registered(sidecar, path);
  const installed = present(path);
  if (!managed.length && installed) throw new InstallerError('conflict');

  if (action === '--check') {
    if (!inChrome.includes(id) || !managed.includes(id) || !installed) throw new InstallerError('missing');
    if (!(lstatSync(path).mode & 0o100) || !verify(path)) throw new InstallerError('signature');
    return 'checked';
  }

  const others = managed.filter(other => other !== id);
  if (!install && !others.length) {
    // The last extension is gone. Unregister first. Keep the separate ChatGPT account store and any unrelated files.
    if (inChrome.length) unlinkSync(registration);
    if (installed) unlinkSync(path);
    if (managed.length) unlinkSync(sidecar);
    if (present(join(directory, licences))) unlinkSync(join(directory, licences));
    return 'removed';
  }

  // Stage on the destination volume. Existing Chrome launches see either complete executable, and each manifest
  // changes in one rename, only when its IDs do.
  const ids = !install ? others : managed.includes(id) ? managed : [...managed, id];
  const stage = mkdtempSync(join(directory, '.install-'));
  const candidate = join(stage, executable);
  const config = join(stage, filename);
  const write = (file: string, current: string[]) => {
    if (current.join() === ids.join()) return;
    writeFileSync(config, manifest(path, ids), { mode: 0o600, flag: 'wx' });
    renameSync(config, file);
  };
  try {
    if (install) {
      copyFileSync(source, candidate);
      chmodSync(candidate, 0o700);
      if (!verify(candidate)) throw new InstallerError('signature');
    }
    write(sidecar, managed);
    if (install) renameSync(candidate, path);
    write(registration, inChrome);
    return !install ? 'removed' : installed ? 'updated' : 'installed';
  } finally {
    for (const file of [candidate, config]) {
      if (lstatSync(file, { throwIfNoEntry: false })) unlinkSync(file);
    }
    rmdirSync(stage);
  }
}
