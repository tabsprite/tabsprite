import { expect, it, vi } from 'vitest';
import type { AntigravityReply } from '@src/ui/antigravity';
import { startWithGoogle } from '../google-start';
import type { GoogleOp } from '../google-start';

const missing: AntigravityReply = { type: 'status', status: { installed: false } };
const at = (signedIn: boolean): AntigravityReply => ({
  type: 'status',
  status: { installed: true, version: '1.6.2', signedIn },
});
const models: AntigravityReply = { type: 'models', count: 3 };

async function run(replies: Partial<Record<GoogleOp, AntigravityReply>>) {
  const ask = vi.fn(async (op: GoogleOp) => replies[op]!);
  const problem = await startWithGoogle(ask);
  return { problem, asked: ask.mock.calls.map(([op]) => op) };
}

it('does only the steps that are left', async () => {
  expect(await run({ status: missing, install: at(false), signIn: at(true), models })).toEqual({
    problem: undefined,
    asked: ['status', 'install', 'signIn', 'models'],
  });
  expect((await run({ status: at(false), signIn: at(true), models })).asked).toEqual(['status', 'signIn', 'models']);
  expect((await run({ status: at(true), models })).asked).toEqual(['status', 'models']);
  // Installed where the user had signed in before.
  expect((await run({ status: missing, install: at(true), models })).asked).toEqual(['status', 'install', 'models']);
});

it('stops at the first problem', async () => {
  const error = (reason: 'helper' | 'signature' | 'signInFailed'): AntigravityReply => ({ type: 'error', reason });
  expect(await run({ status: error('helper') })).toEqual({ problem: 'helper', asked: ['status'] });
  expect(await run({ status: missing, install: error('signature') })).toEqual({
    problem: 'signature',
    asked: ['status', 'install'],
  });
  expect((await run({ status: at(false), signIn: error('signInFailed') })).problem).toBe('signInFailed');
  expect((await run({ status: at(false), signIn: at(false) })).problem).toBe('signInFailed');
  expect((await run({ status: at(true), models: { type: 'models', count: 0 } })).problem).toBe('noModels');
});
