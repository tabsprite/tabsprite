import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { planRestore } from '@src/agent/restore';
import { getRun, putRun } from '@src/store/conversations';
import { closeDb } from '@src/store/db';
import type { Entry, PendingPrompt, RunRecord } from '@src/store/types';
import { EMPTY_GUARDS, ZERO_USAGE } from '@src/store/types';
import { putStatus } from '../run-status';

const record = (patch: Partial<RunRecord> = {}): RunRecord => ({
  conversationId: 'c',
  runId: 'r',
  leafEntryId: null,
  status: 'running',
  steering: [],
  turns: 0,
  usage: ZERO_USAGE,
  debt: [],
  guards: EMPTY_GUARDS,
  tabs: [],
  startedAt: '',
  updatedAt: '',
  ...patch,
});

const question: PendingPrompt = { kind: 'ask-user', request: { kind: 'input', message: 'Which?' }, openedAt: '' };
const payment: PendingPrompt = {
  kind: 'handover',
  request: {},
  openedAt: '',
  answers: { toolCallId: 'q', partialResult: null },
};
const queued = { id: 'm', text: 'and hurry', attachments: [], at: '' };

afterEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
});

describe('the status of a run that goes on', () => {
  it.each([question, payment])('keeps the open card, so a restart opens it again ($kind)', async pendingPrompt => {
    // The card and the queue are in the stored record only.
    await putRun(record({ pendingPrompt, steering: [queued], turns: 3 }));
    await putStatus(record({ status: 'awaiting_user' }));
    const stored = (await getRun('c'))!;
    expect(stored).toMatchObject({ status: 'awaiting_user', pendingPrompt, steering: [queued], turns: 3 });
    const call = { type: 'tool-call', toolCallId: 'q', toolName: 'ask_user', input: {} };
    const branch = [
      { type: 'message', message: { role: 'assistant', parts: [call] } },
      { type: 'intent', toolCallId: 'q', tool: 'ask_user', args: {} },
    ] as unknown as Entry[];
    expect(planRestore(stored, branch)).toMatchObject({ status: 'awaiting_user', reopen: { toolCallId: 'q' } });
  });

  it('has no open card once it runs again', async () => {
    await putRun(record({ status: 'awaiting_user', pendingPrompt: question, turns: 3 }));
    await putStatus(record({ status: 'running' }));
    expect(await getRun('c')).toMatchObject({ status: 'running', pendingPrompt: undefined, turns: 3 });
  });
});

it('a new run replaces the last one, and an ended run is stored as the RunManager has it', async () => {
  await putRun(record({ runId: 'old', status: 'done', turns: 9 }));
  await putStatus(record());
  expect(await getRun('c')).toMatchObject({ runId: 'r', turns: 0 });
  await putRun(record({ pendingPrompt: question, turns: 1 }));
  await putStatus(record({ status: 'done', turns: 4 }));
  const stored = await getRun('c');
  expect(stored).toMatchObject({ status: 'done', turns: 4 });
  expect(stored?.pendingPrompt).toBeUndefined();
});
