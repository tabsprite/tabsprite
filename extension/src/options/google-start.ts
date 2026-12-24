// Free start with a Google account: one click takes Google's `agy` from wherever it is on this Mac to ready for tasks.
import type { AntigravityCommand, AntigravityReply } from '@src/ui/antigravity';

export type GoogleOp = Exclude<AntigravityCommand['op'], 'probe' | 'signOut'>;
export type GoogleProblem = Extract<AntigravityReply, { type: 'error' }>['reason'] | 'noModels';

/** Installs `agy` and signs in where that is still needed, then adds its models. Stops at the first problem. */
export async function startWithGoogle(
  ask: (op: GoogleOp) => Promise<AntigravityReply>,
): Promise<GoogleProblem | undefined> {
  let reply = await ask('status');
  if (reply.type === 'status' && !reply.status.installed) reply = await ask('install');
  if (reply.type === 'status' && reply.status.installed && !reply.status.signedIn) reply = await ask('signIn');
  if (reply.type === 'status') {
    if (!reply.status.installed) return 'failed';
    if (!reply.status.signedIn) return 'signInFailed';
    reply = await ask('models');
  }
  if (reply.type === 'error') return reply.reason;
  return reply.type === 'models' && reply.count ? undefined : 'noModels';
}
