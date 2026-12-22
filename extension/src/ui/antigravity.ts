import type { Result } from '../../../packages/bridge-protocol/index';

export const ANTIGRAVITY_PORT = 'tabsprite.antigravity';
export type AntigravityCommand = { op: 'status' | 'install' | 'signIn' | 'models' };
export type AntigravityReply =
  | { type: 'status'; status: Result['antigravity.status'] }
  /** The models are saved as a provider. */
  | { type: 'models'; count: number }
  | { type: 'error'; reason: 'host' | 'reload' | 'signature' | 'signInFailed' | 'timeout' | 'failed' };
