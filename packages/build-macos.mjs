// Package only. Registering the manifest in Chrome is a separate, opt-in step.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HELPER_ID } from './bridge-protocol/index.ts';
import { manifest } from '../installers/macos/installer.mts';

// The helper embeds an official Node binary. Homebrew's `node` is a stub that loads libnode, so it cannot be one.
const NODE = 'node-v26.15.1-darwin-arm64';
const SHA256 = '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515';

const id = process.argv[2];
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Build on Apple silicon macOS.');
if (id !== undefined && !/^[a-p]{32}$/.test(id)) throw new Error('Pass the exact Chrome extension ID.');
const binary = resolve('dist/tabsprite-helper');
const config = resolve('dist/sea-config.json');
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' });

async function officialNode() {
  const cache = resolve('.cache');
  const archive = join(cache, NODE + '.tar.gz');
  const digest = () => createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (!existsSync(archive) || digest() !== SHA256) {
    const url = `https://nodejs.org/dist/${NODE.split('-')[1]}/${NODE}.tar.gz`;
    console.log('Downloading ' + url);
    const response = await fetch(url);
    if (!response.ok) throw new Error('Download failed: HTTP ' + response.status);
    mkdirSync(cache, { recursive: true });
    writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
    if (digest() !== SHA256) throw new Error('The downloaded Node archive does not match its checksum.');
  }
  run('/usr/bin/tar', ['-xzf', archive, '-C', cache, NODE + '/bin/node', NODE + '/LICENSE']);
  copyFileSync(join(cache, NODE, 'LICENSE'), resolve('dist/NODE_LICENSE'));
  return join(cache, NODE, 'bin', 'node');
}

const node = await officialNode();
writeFileSync(
  config,
  JSON.stringify({
    main: resolve('dist/helper.cjs'),
    output: binary,
    disableExperimentalSEAWarning: true,
    execArgvExtension: 'none',
  }),
);
run(node, ['--build-sea', config]);
// The hardened runtime and entitlements of a release, so a local build behaves like one.
run('/usr/bin/codesign', [
  '--force',
  '--sign',
  '-',
  '--identifier',
  HELPER_ID,
  '--options',
  'runtime',
  '--entitlements',
  resolve('../installers/macos/entitlements.plist'),
  binary,
]);
run('/usr/bin/codesign', ['--verify', binary]);
// An in-place manifest, for running the build output without installing it.
if (id) writeFileSync(resolve('dist', HELPER_ID + '.json'), manifest(binary, [id]));
