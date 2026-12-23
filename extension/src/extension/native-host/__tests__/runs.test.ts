// Runs on a plan, ChatGPT's in most tests, through the real run manager, loop and SDK with a fake host: what a turn sends, and that a
// refusal ends the run with nothing sent again and no other model used.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { closeDb } from '@src/store/db';
import { getRun, putRun } from '@src/store/conversations';
import { DEFAULT_SETTINGS, getLive, providersStorage, settingsStorage, usableModel } from '@src/store/settings';
import { modelCard } from '@src/telegram/model';
import type { PanelEvent } from '@src/ui/protocol';
import { BridgeError } from '../../../../../packages/bridge-protocol/index';
import type { Turn } from '../../../../../packages/bridge-protocol/index';
import { NativeHostClient } from '../client';
import { KEY, refreshPlans, saveModels, savePlan } from '../provider';

vi.mock('../../layer', () => ({
  addPromptRoute: () => undefined,
  controllerReady: Promise.resolve({ closeSession: async () => undefined }),
}));
vi.mock('../../notify', () => ({ notifyFinished: async () => undefined, notifyNeeds: async () => undefined }));
vi.mock('../../agent-session', () => ({
  createAgentSession: () => ({ hasTab: () => false, share: async () => undefined, tabIds: () => [] }),
  layerPort: () => ({ tabs: async () => ({ tabs: [], activeTabId: null }), tabInfo: () => null }),
}));

const MODELS = [
  { slug: 'gpt-6.3-astra', display_name: 'Astra', context_window: 272_000, efforts: ['low', 'medium', 'high'] },
  { slug: 'gpt-6.1-terra', display_name: 'Terra', context_window: 500_000, efforts: ['low', 'medium', 'high'] },
];
const TERRA = { providerId: 'chatgpt', model: 'gpt-6.1-terra' };
const METERED = { id: 'paid', kind: 'openai' as const, name: 'OpenAI', models: [{ name: 'gpt-6-sol' }] };

let local: Record<string, unknown>;
let session: Record<string, unknown>;
const network = vi.fn();

beforeEach(async () => {
  local = { [KEY]: 'mine' };
  session = {};
  const area = (data: Record<string, unknown>) => ({
    get: async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(list.filter(k => k in data).map(k => [k, data[k]])));
    },
    set: async (items: Record<string, unknown>) => void Object.assign(data, structuredClone(items)),
    remove: async (key: string) => void delete data[key],
    onChanged: { addListener: () => undefined },
  });
  // Every other API answers nothing: these runs touch no page.
  const quiet: unknown = new Proxy(async () => undefined, {
    get: (_, key) => (key === 'then' ? undefined : quiet),
  });
  const known = {
    storage: { local: area(local), session: area(session), onChanged: { addListener: () => undefined } },
    permissions: { contains: async () => true },
    tabs: new Proxy({ query: async () => [], get: async () => ({ id: 1, url: 'https://a.test/' }) } as object, {
      get: (target, key) => Reflect.get(target, key) ?? quiet,
    }),
  };
  vi.stubGlobal('chrome', new Proxy(known, { get: (target, key) => Reflect.get(target, key) ?? quiet }));
  vi.stubGlobal('fetch', network);
  vi.stubEnv('OPENAI_API_KEY', 'test-only-metered-key');
  network.mockReset();
  // The storages keep their last value in memory.
  await providersStorage.set([]);
  await settingsStorage.set(DEFAULT_SETTINGS);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
});

/** A host that answers each turn with the next of `replies`: a text, or the code it refuses with. */
function host(...replies: Array<string | BridgeError | Promise<BridgeError>>) {
  const sent: Turn[] = [];
  vi.spyOn(NativeHostClient.prototype, 'stream').mockImplementation(async (ref, body, _signal, emit) => {
    expect(ref).toBe('mine');
    sent.push(body);
    const reply = await (replies.shift() ?? new BridgeError('internal_error'));
    if (reply instanceof BridgeError) {
      if (reply.code === 'response_failed') emit('data: {"type":"response.created","response":{"id":"r"}}\n\n');
      throw reply;
    }
    const item = { type: 'message', id: 'm' };
    const events = [
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_text.delta', item_id: 'm', output_index: 0, delta: reply },
      { type: 'response.output_item.done', output_index: 0, item },
      {
        type: 'response.completed',
        response: { status: 'completed', usage: { input_tokens: 9, output_tokens: 1 } },
      },
    ];
    for (const event of events) emit('data: ' + JSON.stringify(event) + '\n\n');
  });
  return sent;
}

async function manager() {
  const { RunManager } = await import('../../run-manager');
  const runs = new RunManager();
  const events: PanelEvent[] = [];
  const connection = { tabId: 1, conversationId: null as string | null, sink: (e: PanelEvent) => void events.push(e) };
  const send = (text: string, model: typeof TERRA | null) =>
    runs.handle(connection, {
      type: 'send',
      tabId: 1,
      conversationId: connection.conversationId,
      text,
      attachments: [],
      context: [],
      mode: 'ask',
      model,
      reasoning: 'medium',
    });
  const ended = () => vi.waitFor(() => expect(runs.isRunning(connection.conversationId!)).toBe(false), 5000);
  return { runs, events, connection, send, ended };
}

it('lists the models by price, and makes the suggested one the default only when there is no usable model', async () => {
  await saveModels([...MODELS, { slug: 'gpt-6-luna', display_name: 'Luna' }]);
  const [plan] = await providersStorage.get();
  expect(plan.models.map(m => m.name)).toEqual(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.3-astra']);
  expect((await settingsStorage.get()).defaultModel).toEqual(TERRA);

  await providersStorage.set([METERED]);
  await settingsStorage.set(s => ({ ...s, defaultModel: null }));
  await saveModels(MODELS);
  expect((await providersStorage.get()).map(p => p.id)).toEqual(['paid', 'chatgpt']);
  expect((await settingsStorage.get()).defaultModel).toBeNull();
});

it('keeps what the user set on a model when the list is read again', async () => {
  await saveModels(MODELS);
  await providersStorage.set(list =>
    list.map(p => ({ ...p, models: p.models.map(m => ({ ...m, overrides: { contextWindow: 9000 } })) })),
  );
  await saveModels(MODELS.slice(1));
  expect((await providersStorage.get())[0].models).toMatchObject([
    { name: 'gpt-6.1-terra', overrides: { contextWindow: 9000 }, fromApi: { contextWindow: 500_000 } },
  ]);
});

it('never replaces a plan model by another one', async () => {
  await providersStorage.set([METERED]);
  await saveModels(MODELS);
  const providers = await providersStorage.get();
  const paid = { providerId: 'paid', model: 'gpt-6-sol' };
  expect(usableModel(providers, TERRA, paid)).toEqual(TERRA);
  expect(usableModel(providers, { ...TERRA, model: 'gone' }, paid)).toBeNull();
  expect(usableModel([METERED], TERRA, paid)).toBeNull();
  expect(usableModel(providers, null)).toEqual(paid);
  expect(usableModel(providers.slice(1), null)).toBeNull();
});

it('marks the suggested model on its Telegram button', async () => {
  await saveModels(MODELS);
  const card = modelCard(await providersStorage.get(), await settingsStorage.get(), null, false);
  expect(card.buttons.map(row => row.map(b => b.text))).toEqual([
    ['✓ gpt-6.1-terra · Recommended'],
    ['gpt-6.3-astra'],
    ['Low', '✓ Medium', 'High'],
  ]);
});

it('runs a task on the plan with its tools and effort', async () => {
  await saveModels(MODELS);
  const sent = host('Hello there.', 'Hello there.', 'Hello there.');
  const { send, ended, connection } = await manager();
  await send('Say hello', TERRA);
  await ended();
  expect(sent[0]).toMatchObject({ model: 'gpt-6.1-terra', reasoning: { effort: 'medium' } });
  expect(sent[0].tools?.map(tool => tool.name)).toContain('done');
  expect(await getRun(connection.conversationId!)).toMatchObject({ model: { provider: 'chatgpt' } });
  expect(JSON.stringify(sent)).not.toMatch(/local-host-only|test-only-metered-key/);
  expect(network).not.toHaveBeenCalled();
});

it.each(['http_429', 'response_failed', 'auth_required', 'unavailable'] as const)(
  'ends the run at %s, hands the queue back and sends nothing more',
  async code => {
    await providersStorage.set([METERED]);
    await saveModels(MODELS);
    const refusal = Promise.withResolvers<BridgeError>();
    const sent = host(refusal.promise);
    const { runs, send, ended, events, connection } = await manager();
    await send('Do it', TERRA);
    await vi.waitFor(() => expect(sent).toHaveLength(1), 5000);
    await send('And this', TERRA);
    await runs.handle(connection, { type: 'compact', conversationId: connection.conversationId! });
    refusal.resolve(new BridgeError(code));
    await ended();
    const run = await getRun(connection.conversationId!);
    expect(run?.status).toBe('failed');
    expect(run?.reason).toMatch(/ChatGPT/);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'queue', items: [], returned: [expect.objectContaining({ text: 'And this' })] }),
    );
    expect(sent).toHaveLength(1);
    expect(network).not.toHaveBeenCalled();
  },
);

it('asks for a choice instead of moving to the default when the browser forgot the plan was chosen', async () => {
  await providersStorage.set([METERED]);
  await saveModels(MODELS);
  await settingsStorage.set(s => ({ ...s, defaultModel: { providerId: 'paid', model: 'gpt-6-sol' } }));
  const sent = host(new BridgeError('http_429'));
  const { runs, send, ended, connection } = await manager();
  await send('Do it', TERRA);
  await ended();
  const id = connection.conversationId!;
  for (const key of Object.keys(session)) delete session[key];
  expect(await getLive(id)).toBeUndefined();
  // However often it is tried.
  for (const text of ['Go on', 'Again']) {
    await send(text, null);
    await ended();
    expect(await getRun(id)).toMatchObject({ status: 'failed', reason: expect.stringMatching(/Choose a model/) });
    expect(network).not.toHaveBeenCalled();
  }
  // Continue is no different.
  await putRun({ ...(await getRun(id))!, status: 'capped', reason: undefined });
  await runs.handle(connection, { type: 'continue', conversationId: id });
  await ended();
  expect((await getRun(id))?.reason).toMatch(/Choose a model/);
  // The user's own choice is followed.
  network.mockRejectedValue(new Error('offline'));
  await send('On the paid one', { providerId: 'paid', model: 'gpt-6-sol' });
  await ended();
  expect(network).toHaveBeenCalled();
  expect(sent).toHaveLength(1);
});

it('says to sign in when no account is registered', async () => {
  await saveModels(MODELS);
  delete local[KEY];
  const sent = host();
  const { send, ended, connection } = await manager();
  await send('Do it', TERRA);
  await ended();
  expect((await getRun(connection.conversationId!))?.reason).toMatch(/not signed in/);
  expect(sent).toHaveLength(0);
});

describe('on Antigravity', () => {
  const HELIUM = { providerId: 'antigravity', model: 'gemini-helium' };
  const profile = { fromApi: { at: '', contextWindow: 100_000, vision: true, reasons: true, acceptsNone: false } };
  beforeEach(async () => {
    await providersStorage.set([METERED]);
    await savePlan('antigravity', 'Antigravity', [
      { name: 'gemini-4-neon', ...profile },
      { name: 'gemini-helium', ...profile },
    ]);
  });
  /** `agy`, whose one turn says `text` and ends as `end`. */
  function agy(end: Promise<'complete' | 'limit'>, text = '') {
    const tasks: string[] = [];
    vi.spyOn(NativeHostClient.prototype, 'agent').mockImplementation((task, signal, emit) => {
      tasks.push(task.model);
      const ended = new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(new BridgeError('cancelled'))),
      );
      const send = async () => {
        const how = await end;
        if (text) emit({ type: 'text', text });
        emit({ type: 'turn', end: how });
      };
      return { ended, send: () => void send() };
    });
    return tasks;
  }

  it('runs the task there, with the suggested model first and the chosen effort', async () => {
    expect((await providersStorage.get())[1].models.map(m => m.name)).toEqual(['gemini-helium', 'gemini-4-neon']);
    const tasks = agy(Promise.resolve('complete'), 'Hello.');
    const { send, ended, connection } = await manager();
    await send('Say hello', HELIUM);
    await ended();
    expect(tasks).toEqual(['gemini-helium-medium']);
    const run = await getRun(connection.conversationId!);
    expect(run).toMatchObject({ status: 'done', outcome: 'success', model: { provider: 'antigravity' } });
    expect(network).not.toHaveBeenCalled();
  });

  it('puts the models of saved plans in order of price, names the Google account, and leaves the rest', async () => {
    const [paid, plan] = await providersStorage.get();
    const names = ['gemini-helium', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen'];
    const chatgpt = { id: 'chatgpt', kind: 'chatgpt' as const, name: 'ChatGPT' };
    await providersStorage.set([
      paid,
      { ...plan, models: names.map(name => ({ name, ...profile })) },
      { ...chatgpt, models: [{ name: 'gpt-6.1-terra' }, { name: 'gpt-6-luna' }] },
    ]);
    await refreshPlans();
    const [first, second, third] = await providersStorage.get();
    expect(first).toEqual(METERED);
    expect(second.name).toBe('Google account');
    expect(second.models).toEqual([0, 3, 1, 2].map(i => ({ name: names[i], ...profile })));
    expect(third.models.map(m => m.name)).toEqual(['gpt-6-luna', 'gpt-6.1-terra']);
    const write = vi.spyOn(providersStorage, 'set');
    await refreshPlans();
    expect(write).not.toHaveBeenCalled();
  });

  it('ends at a used-up quota, hands the queue back and uses no other model', async () => {
    const end = Promise.withResolvers<'limit'>();
    const tasks = agy(end.promise);
    const { runs, send, ended, events, connection } = await manager();
    await send('Do it', HELIUM);
    await vi.waitFor(() => expect(tasks).toHaveLength(1), 5000);
    await send('And this', HELIUM);
    end.resolve('limit');
    await ended();
    expect((await getRun(connection.conversationId!))?.reason).toMatch(/quota/);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'queue', items: [], returned: [expect.objectContaining({ text: 'And this' })] }),
    );
    await runs.handle(connection, { type: 'compact', conversationId: connection.conversationId! });
    expect(JSON.stringify(events.at(-1))).toMatch(/Nothing to compact/);
    // The browser forgot the choice: the default is not taken in its place.
    for (const key of Object.keys(session)) delete session[key];
    await send('Go on', null);
    await ended();
    expect((await getRun(connection.conversationId!))?.reason).toMatch(/used your Google account/);
    expect(tasks).toHaveLength(1);
    expect(network).not.toHaveBeenCalled();
  });
});
