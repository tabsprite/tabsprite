// Settings asks the host to find, install or sign in to Google's `agy`. No task runs on it yet.
import { z } from 'zod';
import { ANTIGRAVITY_PORT } from '@src/ui/antigravity';
import type { AntigravityCommand, AntigravityReply } from '@src/ui/antigravity';
import { BridgeError } from '../../../../packages/bridge-protocol/index';
import { NativeHostClient } from './client';
import { listen } from './listen';

async function execute(cmd: AntigravityCommand, signal: AbortSignal): Promise<AntigravityReply> {
  return { type: 'status', status: await new NativeHostClient().call(`antigravity.${cmd.op}`, {}, signal) };
}

function failure(error: unknown): AntigravityReply {
  switch (error instanceof BridgeError ? error.code : 'unavailable') {
    // A host from before this feature closes the connection, so it looks like a missing one.
    case 'unavailable':
    case 'version_mismatch':
    case 'unsupported_capability':
      return { type: 'error', reason: 'host' };
    case 'forbidden':
      return { type: 'error', reason: 'signature' };
    case 'auth_denied':
      return { type: 'error', reason: 'signInFailed' };
    case 'timeout':
      return { type: 'error', reason: 'timeout' };
    default:
      return { type: 'error', reason: 'failed' };
  }
}

export function listenForAntigravity() {
  const command = z.strictObject({ op: z.enum(['status', 'install', 'signIn']) });
  listen(ANTIGRAVITY_PORT, command, execute, failure);
}
