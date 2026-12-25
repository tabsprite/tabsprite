// Google's `agy` for the settings page: find, install, sign in and list its models. Tasks are in antigravity-run.ts.
import { z } from 'zod';
import { AGY, agyModels } from '@src/llm/antigravity';
import { settingsStorage } from '@src/store/settings';
import { ANTIGRAVITY_PORT, QUOTA_PORT } from '@src/ui/antigravity';
import type { AntigravityCommand, AntigravityReply, QuotaReply } from '@src/ui/antigravity';
import { setLanguage, t } from '@src/ui/i18n';
import { BridgeError } from '../../../../packages/bridge-protocol/index';
import { HelperClient } from './client';
import { listen } from './listen';
import { probeAgy } from './probe';
import { savePlan } from './provider';

/** The window `agy` 1.6.2 reports for its models. A run stores what `agy` reports then, which goes before this. */
const WINDOW = 1_048_576;

async function execute(cmd: AntigravityCommand, signal: AbortSignal): Promise<AntigravityReply> {
  const client = new HelperClient();
  if (cmd.op === 'probe') {
    try {
      await probeAgy(client, cmd.model, signal);
      return { type: 'passed' };
    } catch (error) {
      // The helper stops a task in which `agy` uses anything but the tools it was given.
      if (error instanceof BridgeError && error.code === 'forbidden') return { type: 'error', reason: 'tools' };
      throw error;
    }
  }
  if (cmd.op !== 'models') {
    const status = await client.call(`antigravity.${cmd.op}`, {}, signal);
    return { type: 'status', status, helperVersion: client.helperVersion };
  }
  const models = agyModels((await client.call('antigravity.models', {}, signal)).models);
  const at = new Date().toISOString();
  const fromApi = { at, contextWindow: WINDOW, vision: true, reasons: true, acceptsNone: false };
  const entries = models.map(name => ({ name, fromApi }));
  await setLanguage((await settingsStorage.get()).uiLanguage);
  if (entries.length) await savePlan(AGY, t('antigravity.title'), entries);
  return { type: 'models', count: models.length };
}

function failure(error: unknown): AntigravityReply {
  switch (error instanceof BridgeError ? error.code : 'unavailable') {
    // A helper from before this feature closes the connection, so it looks like a missing one.
    case 'unavailable':
    case 'version_mismatch':
    case 'unsupported_capability':
      return { type: 'error', reason: 'helper' };
    case 'forbidden':
      return { type: 'error', reason: 'signature' };
    case 'auth_denied':
      return { type: 'error', reason: 'signInFailed' };
    case 'verification_required':
      return { type: 'error', reason: 'verify' };
    case 'auth_required':
      return { type: 'error', reason: 'signedOut' };
    case 'http_429':
      return { type: 'error', reason: 'limit' };
    case 'timeout':
      return { type: 'error', reason: 'timeout' };
    default:
      return { type: 'error', reason: 'failed' };
  }
}

export function listenForAntigravity() {
  // Settings may request only the fixed test, never input of its own.
  const command = z.union([
    z.strictObject({ op: z.enum(['status', 'install', 'signIn', 'signOut', 'models']) }),
    z.strictObject({ op: z.literal('probe'), model: z.string().regex(/^gemini-[a-z0-9.-]{1,48}$/) }),
  ]);
  // The welcome page has the same steps, for free start.
  listen(ANTIGRAVITY_PORT, command, execute, failure, ['/options.html', '/welcome.html']);
  // The side panel may ask what is left of the quota, and nothing else.
  listen<Record<string, never>, QuotaReply>(
    QUOTA_PORT,
    z.strictObject({}),
    async (_, signal) => ({
      type: 'quota',
      limits: (await new HelperClient().call('antigravity.usage', {}, signal)).limits,
    }),
    error => {
      const code = error instanceof BridgeError ? error.code : 'unavailable';
      if (code === 'auth_required') return { type: 'error', reason: 'signIn' };
      // A helper from before this feature closes the connection, so it looks like a missing one.
      const helper = ['unavailable', 'version_mismatch', 'unsupported_capability'].includes(code);
      return { type: 'error', reason: helper ? 'helper' : 'failed' };
    },
    ['/options.html', '/sidepanel.html'],
  );
}

/** Why no task can start on `agy` now, as far as Chrome knows. The helper checks the rest. */
export async function antigravityProblem(): Promise<string | undefined> {
  await setLanguage((await settingsStorage.get()).uiLanguage);
  if (!(await chrome.permissions.contains({ permissions: ['nativeMessaging'] }))) return t('antigravity.run.helper');
  if (typeof chrome.runtime.connectNative !== 'function') return t('chatgpt.reload');
  return undefined;
}

/** What the user reads when a task on `agy` cannot go on. It is not tried again, and no other model takes over. */
export function antigravityReason(error: unknown): string {
  const code = error instanceof BridgeError ? error.code : 'internal_error';
  switch (code) {
    case 'auth_required':
      return t('antigravity.run.signIn');
    case 'forbidden':
      return t('antigravity.run.forbidden');
    case 'unavailable':
    case 'version_mismatch':
    case 'unsupported_capability':
      return t('antigravity.run.helper');
    default:
      return t('antigravity.run.failed', { code });
  }
}
