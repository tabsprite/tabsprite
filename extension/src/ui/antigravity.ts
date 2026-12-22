import type { Result } from '../../../packages/bridge-protocol/index';

export const ANTIGRAVITY_PORT = 'tabsprite.antigravity.poc';
export type AntigravityCommand = { op: 'status' | 'install' | 'signIn' };
export type AntigravityReply =
  | { type: 'status'; status: Result['antigravity.status'] }
  | { type: 'error'; reason: 'host' | 'reload' | 'signature' | 'signInFailed' | 'timeout' | 'failed' };
