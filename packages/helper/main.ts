import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInstaller } from '../../installers/macos/cli.mts';
import { HELPER_ID } from '../bridge-protocol/index.ts';
import { Vault } from './storage.ts';
import { Accounts } from './accounts.ts';
import { Antigravity, route } from './antigravity.ts';
import { RELAY, relay } from './antigravity-run.ts';
import { handler } from './transport.ts';
import { serve } from './port.ts';
import { frames, encode } from './framing.ts';
import { enableLog } from './log.ts';

async function main() {
  const origin = process.argv[2];
  // `agy` starts this same program to reach the browser tools of the task it runs.
  if (origin === RELAY) return relay(process.argv[3]);
  // Management commands are local argv only, never native messaging frames.
  if (origin?.startsWith('--')) return runInstaller(process.argv.slice(2));
  if (!/^chrome-extension:\/\/[a-p]{32}\/$/.test(origin)) throw new Error();
  // Use the manifest packaged alongside this executable, independent of Chrome's cwd.
  const filename = join(dirname(process.argv[1]), HELPER_ID + '.json');
  const manifest = JSON.parse(await readFile(filename, 'utf8'));
  if (manifest.name !== HELPER_ID || manifest.path !== process.argv[1] || !manifest.allowed_origins?.includes(origin))
    throw new Error();
  const directory = join(homedir(), 'Library', 'Application Support', 'TabSprite', 'ChatGPT');
  enableLog(join(directory, 'helper.log'));
  const vault = new Vault(directory);
  await serve(
    frames(process.stdin),
    frame =>
      new Promise<void>((resolve, reject) => {
        process.stdout.write(encode(frame), error => (error ? reject(error) : resolve()));
      }),
    route(new Antigravity(homedir(), { relay: [process.argv[1], RELAY] }), handler(new Accounts(vault))),
  );
}

// No exception detail reaches Chrome. Native messaging reserves stdout for frames.
process.stdout.on('error', () => process.stdin.destroy());
void main().catch(() => {
  process.exitCode = 1;
});
