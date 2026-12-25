import type { Result } from '../../../packages/bridge-protocol/index';

export const ANTIGRAVITY_PORT = 'tabsprite.antigravity';
export type AntigravityCommand =
  { op: 'status' | 'install' | 'signIn' | 'signOut' | 'models' } | { op: 'probe'; model: string };
export type AntigravityReply =
  | { type: 'status'; status: Result['antigravity.status']; helperVersion?: string }
  /** The models are saved as a provider. */
  | { type: 'models'; count: number }
  | { type: 'passed' }
  | {
      type: 'error';
      reason:
        | 'helper'
        | 'reload'
        | 'signature'
        | 'signInFailed'
        | 'verify'
        | 'signedOut'
        | 'limit'
        | 'tools'
        | 'timeout'
        | 'failed';
    };

/** What is left of the Gemini quota of the signed-in account: one empty message, one reply. */
export const QUOTA_PORT = 'tabsprite.antigravity.quota';
export type QuotaLimit = Result['antigravity.usage']['limits'][number];
export type QuotaReply =
  { type: 'quota'; limits: QuotaLimit[] } | { type: 'error'; reason: 'helper' | 'reload' | 'signIn' | 'failed' };
