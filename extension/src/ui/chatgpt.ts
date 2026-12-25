import type { Result } from '../../../packages/bridge-protocol/index';

export const CHATGPT_PORT = 'tabsprite.chatgpt.poc';
/** The package of the latest release; `release.yml` gives it this name. */
export const HELPER_PACKAGE =
  'https://github.com/tabsprite/tabsprite/releases/latest/download/TabSprite-Helper-macOS.pkg';
/** Helper 0.1.0 has one Google sign-in for the Mac user, refuses a request that names a profile and cannot sign out. */
export const knowsProfiles = (version: string | undefined) => !!version && version !== '0.1.0';
export type PlanCommand =
  | { op: 'status' | 'signIn' | 'signInOther' }
  | { op: 'signOut' | 'models'; accountRef: string }
  | { op: 'probe'; accountRef: string; model: string };

export type PlanReply =
  // `registered`: an account signed in here before, which `signIn` returns to and `signInOther` replaces.
  | { type: 'status'; status: Result['auth.status']; registered: boolean; helperVersion?: string }
  | { type: 'models'; models: Result['models.list']['models'] }
  | { type: 'signedOut'; confirmed: boolean }
  | { type: 'passed' }
  | {
      type: 'error';
      reason: 'helper' | 'reload' | 'update' | 'denied' | 'grant' | 'limit' | 'failedStream' | 'failed';
    };
