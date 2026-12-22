// The ChatGPT plan as one of the configured providers: its entry in the providers, and the transport its runs use.
import { PLAN, PlanError, planRoles } from '@src/llm/plan';
import { planFetch } from '@src/llm/chatgpt';
import { providersStorage, settingsStorage, usableModel } from '@src/store/settings';
import type { ModelEntry, ProviderConfig } from '@src/store/settings';
import { setLanguage, t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { BridgeError, id } from '../../../../packages/bridge-protocol/index';
import type { Result } from '../../../../packages/bridge-protocol/index';
import { NativeHostClient } from './client';

/** The account signed in here, as the host's opaque reference. */
export const KEY = 'tabsprite.chatgpt.registration';

/**
 * Writes the models the account lists as the plan's provider, the suggested ones first. It is the default only when no
 * model is usable yet: a default the user has is never changed.
 */
export async function saveModels(models: Result['models.list']['models']): Promise<void> {
  const roles = planRoles(models.map(m => m.slug));
  const order = [...roles.keys()];
  const rank = (slug: string) => (roles.has(slug) ? order.indexOf(slug) : order.length);
  const at = new Date().toISOString();
  const listed = [...models].sort((a, b) => rank(a.slug) - rank(b.slug));
  await providersStorage.set(list => {
    const old = list.find(p => p.id === PLAN);
    const entries: ModelEntry[] = listed.map(m => ({
      ...old?.models.find(o => o.name === m.slug),
      name: m.slug,
      fromApi: {
        at,
        ...(m.context_window ? { contextWindow: m.context_window } : {}),
        ...(m.efforts ? { reasons: m.efforts.length > 0, acceptsNone: m.efforts.includes('none') } : {}),
      },
    }));
    const provider: ProviderConfig = { id: PLAN, kind: PLAN, name: 'ChatGPT', models: entries };
    return old ? list.map(p => (p.id === PLAN ? provider : p)) : [...list, provider];
  });
  const model = order[0] ?? listed[0]?.slug;
  const providers = await providersStorage.get();
  if (model)
    await settingsStorage.set(s =>
      s.defaultModel || usableModel(providers) ? s : { ...s, defaultModel: { providerId: PLAN, model } },
    );
}

/** What the user reads when a plan request fails. None of these is retried, and none moves to another model. */
function reason(code: BridgeError['code']): MessageKey {
  switch (code) {
    case 'http_429':
      return 'chatgpt.run.limit';
    case 'response_failed':
      return 'chatgpt.run.stopped';
    case 'auth_required':
    case 'auth_denied':
    case 'account_mismatch':
      return 'chatgpt.run.signIn';
    case 'grant_missing':
      return 'chatgpt.grant';
    case 'forbidden':
      return 'chatgpt.denied';
    case 'version_mismatch':
    case 'unsupported_capability':
      return 'chatgpt.update';
    case 'unavailable':
      return 'chatgpt.run.host';
    default:
      return 'chatgpt.run.failed';
  }
}

/** The transport of a run, bound to the account signed in now; or why there is none. */
export async function plan(model: string): Promise<{ fetch: typeof fetch } | { problem: string }> {
  await setLanguage((await settingsStorage.get()).uiLanguage);
  const saved = id.safeParse((await chrome.storage.local.get(KEY))[KEY]);
  if (!saved.success) return { problem: t('chatgpt.run.signIn') };
  if (!(await chrome.permissions.contains({ permissions: ['nativeMessaging'] })))
    return { problem: t('chatgpt.run.host') };
  if (typeof chrome.runtime.connectNative !== 'function') return { problem: t('chatgpt.reload') };
  const client = new NativeHostClient();
  const explain = (error: unknown): never => {
    const code = error instanceof BridgeError ? error.code : 'internal_error';
    throw new PlanError(t(reason(code), { code }));
  };
  const send = planFetch(model, (body, signal, emit) => client.stream(saved.data, body, signal, emit).catch(explain));
  return { fetch: (url, init) => send(url, init).catch(explain) };
}
