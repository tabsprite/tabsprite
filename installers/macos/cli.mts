import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { isSea } from 'node:sea';
import { STORE_ID } from '../../packages/bridge-protocol/store.ts';
import { messages } from '../../packages/local-host/messages.ts';
import { actions, InstallerError, manage } from './installer.mts';

export function runInstaller(args: string[]) {
  const catalogue = messages(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '');
  try {
    const action = actions.find(name => name === args[0]);
    if (
      !action ||
      args.length > 2 ||
      !isSea() ||
      process.platform !== 'darwin' ||
      process.arch !== 'arm64' ||
      process.getuid?.() === 0
    )
      throw new InstallerError('usage');
    const result = manage(action, args[1] ?? STORE_ID, {
      home: homedir(),
      source: process.execPath,
      verify: binary =>
        spawnSync('/usr/bin/codesign', ['--verify', '--strict', binary], {
          env: {},
          stdio: 'ignore',
          timeout: 15_000,
        }).status === 0,
    });
    process.stderr.write(catalogue[`chatgpt.setup.${result}`] + '\n');
  } catch (error) {
    const reason = error instanceof InstallerError ? error.reason : 'error';
    process.stderr.write(catalogue[`chatgpt.setup.${reason}`] + '\n');
    process.exitCode = 1;
  }
}
