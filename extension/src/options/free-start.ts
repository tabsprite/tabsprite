// Free start: a new user's own free Gemini API key is all it takes. The key's models are listed, a model Google offers
// for free is tested, and both are stored as the default. Nothing is stored unless the model can run the agent.
import { listModels } from '@src/llm';
import { newId } from '@src/store/conversations';
import { keysStorage, providersStorage, settingsStorage } from '@src/store/settings';
import type { ProviderConfig } from '@src/store/settings';
import { testModel } from './model-test';

/** The models of Gemini's free tier to use, best first. See https://aistudio.google.com/docs/pricing. */
const FREE_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] as const;
export const FREE_GEMINI = FREE_MODELS[0];

export type FreeStart =
  | { ok: true; model: string }
  /** `key`: Google refused it. `limit`: the free quota is used up. `model`: the key has none of the free models. */
  | { ok: false; reason: 'key' | 'limit' | 'model' }
  | { ok: false; reason: 'other'; message: string };

/** Google answers 400 with this text for a key it does not know, and 401 for one it made a moment ago. */
const REFUSED = /API[ _]key[ _](not valid|invalid|expired)|API_KEY_INVALID/i;
const LIMITED = /RESOURCE_EXHAUSTED|exceeded your current quota|too many requests|rate limit/i;

function problem(message: string, status?: number): FreeStart {
  if (status === 401 || REFUSED.test(message)) return { ok: false, reason: 'key' };
  if (status === 429 || LIMITED.test(message)) return { ok: false, reason: 'limit' };
  return { ok: false, reason: 'other', message };
}

export async function startFree(key: string): Promise<FreeStart> {
  const apiKey = key.trim();
  let listed: string[];
  try {
    const list = await listModels({ kind: 'gemini', apiKey });
    listed = [...list.models, ...list.hidden];
  } catch (error) {
    const e = error as Error & { status?: number };
    return problem(e.message, e.status);
  }
  const model = FREE_MODELS.find(name => listed.includes(name));
  if (!model) return { ok: false, reason: 'model' };

  const { result, patch } = await testModel({ id: '', kind: 'gemini', name: '', models: [] }, model, apiKey, true);
  if (!result?.ok) return problem(result?.error ?? '');
  if (!result.toolCalling) return { ok: false, reason: 'model' };

  // A Gemini provider that holds another key, perhaps a paid one, is left alone.
  const keys = await keysStorage.get();
  const existing = (await providersStorage.get()).find(
    p => p.kind === 'gemini' && !p.baseUrl && (!keys[p.id] || keys[p.id] === apiKey),
  );
  const provider: ProviderConfig = existing ?? { id: newId(), kind: 'gemini', name: 'Google Gemini', models: [] };
  const { tested, ...facts } = patch;
  const entry = {
    name: model,
    ...facts,
    ...(tested ? { tested: { ...tested, at: new Date().toISOString() } } : {}),
  };
  await keysStorage.set(k => ({ ...k, [provider.id]: apiKey }));
  await providersStorage.set(list => [
    ...list.filter(p => p.id !== provider.id),
    { ...provider, models: [...provider.models.filter(m => m.name !== model), entry] },
  ]);
  await settingsStorage.set(s => ({ ...s, defaultModel: { providerId: provider.id, model } }));
  return { ok: true, model };
}
