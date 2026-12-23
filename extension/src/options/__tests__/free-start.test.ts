import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Llm from '@src/llm';
import { keysStorage, providersStorage, settingsStorage } from '@src/store/settings';
import { FREE_GEMINI, startFree } from '../free-start';

const llm = vi.hoisted(() => ({ listModels: vi.fn(), testConnection: vi.fn(), readModelInfo: vi.fn() }));
vi.mock('@src/llm', async original => ({ ...(await original<typeof Llm>()), ...llm }));

const PAID = { id: 'paid', kind: 'gemini' as const, name: 'Google Gemini', models: [{ name: 'gemini-4-neon' }] };

beforeEach(async () => {
  const local: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          Object.fromEntries([keys].flat().flatMap(k => (k in local ? [[k, local[k]]] : []))),
        set: async (items: Record<string, unknown>) => void Object.assign(local, items),
        onChanged: { addListener: () => undefined },
      },
    },
  });
  await providersStorage.set([]);
  await keysStorage.set({});
  await settingsStorage.set(s => ({ ...s, defaultModel: null }));
  llm.listModels.mockResolvedValue({ models: ['gemini-4-neon', FREE_GEMINI], hidden: [] });
  llm.readModelInfo.mockResolvedValue(undefined);
  llm.testConnection.mockResolvedValue({ ok: true, toolCalling: true, ms: 1 });
});
afterEach(() => vi.unstubAllGlobals());

describe('startFree', () => {
  it('stores the key and makes the free model the default', async () => {
    expect(await startFree(' key ')).toEqual({ ok: true, model: FREE_GEMINI });
    const [provider] = await providersStorage.get();
    expect(provider).toMatchObject({ kind: 'gemini', models: [{ name: FREE_GEMINI, noToolCalling: false }] });
    expect(await keysStorage.get()).toEqual({ [provider.id]: 'key' });
    expect((await settingsStorage.get()).defaultModel).toEqual({ providerId: provider.id, model: FREE_GEMINI });
  });

  it('leaves a provider with another key alone', async () => {
    await providersStorage.set([PAID]);
    await keysStorage.set({ paid: 'paid-key' });
    await startFree('key');
    const providers = await providersStorage.get();
    expect(providers).toHaveLength(2);
    expect(providers[0]).toEqual(PAID);
    expect((await keysStorage.get()).paid).toBe('paid-key');
  });

  it.each([
    ['key', '400 API key not valid. Please pass a valid API key.', 400],
    ['key', '401 Unauthorized', 401],
    ['limit', '429 Too Many Requests', 429],
    ['other', 'Could not reach generativelanguage.googleapis.com', undefined],
  ])('says %s when listing fails with "%s"', async (reason, message, status) => {
    llm.listModels.mockRejectedValue(Object.assign(new Error(message), { status }));
    expect(await startFree('key')).toMatchObject({ ok: false, reason });
    expect(await providersStorage.get()).toEqual([]);
    expect(await keysStorage.get()).toEqual({});
  });

  it('stores nothing when the test fails or the free models are missing', async () => {
    llm.testConnection.mockResolvedValue({ ok: false, error: 'You exceeded your current quota', ms: 1 });
    expect(await startFree('key')).toEqual({ ok: false, reason: 'limit' });
    llm.testConnection.mockResolvedValue({ ok: true, toolCalling: false, ms: 1 });
    expect(await startFree('key')).toEqual({ ok: false, reason: 'model' });
    llm.listModels.mockResolvedValue({ models: ['gemini-4-neon'], hidden: [] });
    expect(await startFree('key')).toEqual({ ok: false, reason: 'model' });
    expect(await providersStorage.get()).toEqual([]);
  });
});
