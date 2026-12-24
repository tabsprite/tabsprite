import { z } from 'zod';
import { settingsStorage } from '@src/store/settings';
import { CHATGPT_PORT } from '@src/ui/chatgpt';
import type { PlanCommand, PlanReply } from '@src/ui/chatgpt';
import { BridgeError, id } from '../../../../packages/bridge-protocol/index';
import { HelperClient } from './client';
import { KEY, refreshPlans, saveModels } from './provider';
import { listen } from './listen';
import { probe } from './probe';

async function execute(cmd: PlanCommand, signal: AbortSignal): Promise<PlanReply> {
  const client = new HelperClient();
  const saved = id.optional().safeParse((await chrome.storage.local.get(KEY))[KEY]);
  if (!saved.success) throw new BridgeError('account_mismatch');
  const ref = saved.data;
  const target = ref === undefined ? {} : { accountRef: ref };
  if (cmd.op === 'status') {
    const found = await client.call('auth.status', target, signal);
    if (ref && found.signedIn && found.accountRef !== ref) throw new BridgeError('account_mismatch');
    // Helper 0.1.0 answers with the account of another Chrome profile when this one has none.
    const status = ref ? found : { signedIn: false as const };
    return {
      type: 'status',
      status,
      registered: ref !== undefined,
      helperVersion: client.helperVersion,
    };
  }
  if (cmd.op === 'signIn' || cmd.op === 'signInOther') {
    const same = cmd.op === 'signIn';
    const account = await client.call('auth.signIn', same ? target : {}, signal);
    if (same && ref && account.accountRef !== ref) throw new BridgeError('account_mismatch');
    await chrome.storage.local.set({ [KEY]: account.accountRef });
    return {
      type: 'status',
      status: { signedIn: true, ...account },
      registered: true,
      helperVersion: client.helperVersion,
    };
  }
  if (!('accountRef' in cmd)) throw new BridgeError('invalid_request');
  const { accountRef } = cmd;
  if (accountRef !== ref) throw new BridgeError('account_mismatch');
  if (cmd.op === 'signOut') {
    const result = await client.call('auth.signOut', { accountRef }, signal);
    return { type: 'signedOut', confirmed: result.revocationConfirmed };
  }
  const { models } = await client.call('models.list', { accountRef }, signal);
  if (cmd.op === 'probe') {
    if (!models.some(m => m.slug === cmd.model)) throw new BridgeError('invalid_request');
    await probe(client, accountRef, cmd.model, signal);
    return { type: 'passed' };
  }
  await saveModels(models);
  return { type: 'models', models };
}

function failure(error: unknown): PlanReply {
  const code = error instanceof BridgeError ? error.code : 'unavailable';
  switch (code) {
    case 'http_429':
      return { type: 'error', reason: 'limit' };
    case 'response_failed':
      return { type: 'error', reason: 'failedStream' };
    case 'grant_missing':
      return { type: 'error', reason: 'grant' };
    case 'version_mismatch':
    case 'unsupported_capability':
      return { type: 'error', reason: 'update' };
    case 'unavailable':
      return { type: 'error', reason: 'helper' };
    case 'auth_denied':
    case 'auth_required':
    case 'forbidden':
    case 'account_mismatch':
      return { type: 'error', reason: 'denied' };
    default:
      return { type: 'error', reason: 'failed' };
  }
}

export function listenForChatGPT() {
  const refresh = () => void refreshPlans().catch(() => undefined);
  refresh();
  // The language may have changed.
  settingsStorage.subscribe(refresh);
  // Settings may request only the fixed probe, never arbitrary model input or a URL.
  const command = z.union([
    z.strictObject({ op: z.enum(['status', 'signIn', 'signInOther']) }),
    z.strictObject({ op: z.enum(['signOut', 'models']), accountRef: id }),
    z.strictObject({ op: z.literal('probe'), accountRef: id, model: z.string().min(1).max(128) }),
  ]);
  listen(CHATGPT_PORT, command, execute, failure);
}
