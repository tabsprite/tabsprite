import { z } from 'zod';
import { CHATGPT_PORT } from '@src/ui/chatgpt';
import type { PlanCommand, PlanReply } from '@src/ui/chatgpt';
import { BridgeError, id } from '../../../../packages/bridge-protocol/index';
import { NativeHostClient } from './client';
import { KEY, saveModels } from './provider';
import { probe } from './probe';

async function execute(cmd: PlanCommand, signal: AbortSignal): Promise<PlanReply> {
  if (!(await chrome.permissions.contains({ permissions: ['nativeMessaging'] }))) throw new BridgeError('unavailable');
  // A worker that started before the permission was granted can lack the function until the extension reloads.
  if (typeof chrome.runtime.connectNative !== 'function') return { type: 'error', reason: 'reload' };
  const client = new NativeHostClient();
  const saved = id.optional().safeParse((await chrome.storage.local.get(KEY))[KEY]);
  if (!saved.success) throw new BridgeError('account_mismatch');
  const ref = saved.data;
  const target = ref === undefined ? {} : { accountRef: ref };
  if (cmd.op === 'status') {
    const status = await client.call('auth.status', target, signal);
    if (status.signedIn) {
      if (ref && status.accountRef !== ref) throw new BridgeError('account_mismatch');
      if (!ref) await chrome.storage.local.set({ [KEY]: status.accountRef });
    }
    return {
      type: 'status',
      status,
      registered: ref !== undefined || status.signedIn,
      hostVersion: client.hostVersion,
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
      hostVersion: client.hostVersion,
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
      return { type: 'error', reason: 'host' };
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
  // Settings may request only the fixed probe, never arbitrary model input or a URL.
  const command = z.union([
    z.strictObject({ op: z.enum(['status', 'signIn', 'signInOther']) }),
    z.strictObject({ op: z.enum(['signOut', 'models']), accountRef: id }),
    z.strictObject({ op: z.literal('probe'), accountRef: id, model: z.string().min(1).max(128) }),
  ]);
  const options = chrome.runtime.getURL('/options.html');
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== CHATGPT_PORT) return;
    if (
      port.sender?.id !== chrome.runtime.id ||
      port.sender.url?.split('#')[0] !== options ||
      (port.sender.frameId !== undefined && port.sender.frameId !== 0)
    ) {
      port.disconnect();
      return;
    }
    const controller = new AbortController();
    port.onDisconnect.addListener(() => controller.abort());
    let started = false;
    port.onMessage.addListener((value: unknown) => {
      const parsed = command.safeParse(value);
      if (started || !parsed.success) {
        controller.abort();
        port.disconnect();
        return;
      }
      started = true;
      void execute(parsed.data, controller.signal)
        .catch(failure)
        .then(reply => {
          if (!controller.signal.aborted) port.postMessage(reply);
        })
        .catch(() => controller.abort());
    });
  });
}
