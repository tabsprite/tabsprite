import { afterEach, describe, expect, it, vi } from 'vitest';
import { providersStorage } from '@src/store/settings';
import { ANTIGRAVITY_PORT, QUOTA_PORT } from '@src/ui/antigravity';
import { BridgeError } from '../../../../../packages/bridge-protocol/index';
import type { AgentEvent, AgentInput } from '../../../../../packages/bridge-protocol/index';
import { listenForAntigravity } from '../antigravity';
import { HelperClient } from '../client';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(name = ANTIGRAVITY_PORT, page = 'options.html#antigravity') {
  const reply = Promise.withResolvers<unknown>();
  const disconnect = vi.fn();
  const call = vi.spyOn(HelperClient.prototype, 'call').mockResolvedValue({ installed: false });
  let receive!: (value: unknown) => void;
  let close!: () => void;
  const port = {
    name,
    sender: { id: 'local', url: `chrome-extension://local/${page}`, frameId: 0 },
    disconnect,
    postMessage: reply.resolve,
    onDisconnect: { addListener: (fn: typeof close) => (close = fn) },
    onMessage: { addListener: (fn: typeof receive) => (receive = fn) },
  };
  vi.stubGlobal('chrome', {
    runtime: {
      connectNative: vi.fn(),
      id: 'local',
      getURL: (path: string) => 'chrome-extension://local' + path,
      onConnect: { addListener: (listener: (p: typeof port) => void) => listener(port) },
    },
    permissions: { contains: async () => true },
  });
  listenForAntigravity();
  return { call, receive, close, disconnect, reply: reply.promise };
}

it.each(['status', 'install', 'signIn', 'signOut'])('passes %s to the helper without parameters', async op => {
  const { call, receive, reply } = open();
  receive({ op });
  expect(await reply).toEqual({ type: 'status', status: { installed: false } });
  expect(call).toHaveBeenCalledWith(`antigravity.${op}`, {}, expect.any(AbortSignal));
});

it('serves the welcome page too', async () => {
  const { receive, reply } = open(ANTIGRAVITY_PORT, 'welcome.html');
  receive({ op: 'status' });
  expect(await reply).toEqual({ type: 'status', status: { installed: false } });
});

it('adds the models agy lists as a provider', async () => {
  const { call, receive, reply } = open();
  const data = {};
  const set = async (items: object) => void Object.assign(data, items);
  const area = { get: async () => data, set, onChanged: { addListener: () => undefined } };
  Object.assign(chrome, { storage: { local: area, session: area, onChanged: area.onChanged } });
  const ids = ['low', 'medium', 'high'].map(effort => `gemini-helium-${effort}`);
  call.mockResolvedValue({ models: ids } as never);
  receive({ op: 'models' });
  expect(await reply).toEqual({ type: 'models', count: 1 });
  expect(await providersStorage.get()).toMatchObject([
    { id: 'antigravity', kind: 'antigravity', models: [{ name: 'gemini-helium' }] },
  ]);
});

describe('the test of a model', () => {
  /** `agy`, which does what `act` says once it is asked. */
  function agy(act: (emit: (event: AgentEvent) => void, input: AgentInput) => void) {
    const ended = Promise.withResolvers<never>();
    const agent = vi.spyOn(HelperClient.prototype, 'agent').mockImplementation((_task, signal, emit) => {
      signal.addEventListener('abort', () => ended.reject(new BridgeError('cancelled')));
      return { ended: ended.promise, send: input => queueMicrotask(() => act(emit, input)) };
    });
    return { agent, fail: (code: 'forbidden') => ended.reject(new BridgeError(code)) };
  }
  const call = (color: string): AgentEvent => ({ type: 'call', callId: 'c', name: 'report_color', input: { color } });

  it('passes a model that sees the picture and reads the result, and ends the task', async () => {
    const { receive, reply } = open();
    const { agent } = agy((emit, input) => {
      if (input.type === 'prompt') return emit(call('Red'));
      if (input.type === 'result') emit({ type: 'text', text: input.text });
      emit({ type: 'turn', end: 'complete' });
    });
    receive({ op: 'probe', model: 'gemini-helium' });
    expect(await reply).toEqual({ type: 'passed' });
    const [task, signal] = agent.mock.calls[0];
    expect(task).toMatchObject({ model: 'gemini-helium-low', tools: [{ name: 'report_color' }] });
    expect(signal.aborted).toBe(true);
  });

  it.each([
    ['sees another colour', call('blue'), 'failed'],
    ['calls nothing', { type: 'turn', end: 'complete' }, 'failed'],
    ['has no quota left', { type: 'turn', end: 'limit' }, 'limit'],
  ] as const)('fails a model that %s', async (_, event, reason) => {
    const { receive, reply } = open();
    agy(emit => emit(event as AgentEvent));
    receive({ op: 'probe', model: 'gemini-helium' });
    expect(await reply).toEqual({ type: 'error', reason });
  });

  it('says when agy used a tool of its own', async () => {
    const { receive, reply } = open();
    const { fail } = agy(() => fail('forbidden'));
    receive({ op: 'probe', model: 'gemini-helium' });
    expect(await reply).toEqual({ type: 'error', reason: 'tools' });
  });
});

it('refuses anything beside the fixed operations', () => {
  const { call, receive, disconnect } = open();
  receive({ op: 'install', path: '/tmp/agy' });
  expect(disconnect).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
});

it.each([
  ['unavailable', 'helper'],
  ['forbidden', 'signature'],
  ['auth_denied', 'signInFailed'],
  ['verification_required', 'verify'],
  ['auth_required', 'signedOut'],
  ['timeout', 'timeout'],
  ['upstream_error', 'failed'],
] as const)('explains %s as %s', async (code, reason) => {
  const { call, receive, reply } = open();
  call.mockRejectedValue(new BridgeError(code));
  receive({ op: 'install' });
  expect(await reply).toEqual({ type: 'error', reason });
});

it('cancels the operation when settings close', async () => {
  const { call, receive, close } = open();
  receive({ op: 'signIn' });
  await vi.waitFor(() => expect(call).toHaveBeenCalled());
  close();
  expect(call.mock.calls[0][2].aborted).toBe(true);
});

it.each(['options.html#usage', 'sidepanel.html', 'sidepanel.html#tab=1'])('tells %s what is left', async page => {
  const { call, receive, reply } = open(QUOTA_PORT, page);
  const limits = [{ window: 'weekly', remaining: 0.23 }];
  call.mockResolvedValue({ limits } as never);
  receive({});
  expect(await reply).toEqual({ type: 'quota', limits });
  expect(call).toHaveBeenCalledWith('antigravity.usage', {}, expect.any(AbortSignal));
});

it.each([
  ['auth_required', 'signIn'],
  ['unavailable', 'helper'],
  ['internal_error', 'failed'],
] as const)('explains %s as %s when the quota cannot be read', async (code, reason) => {
  const { call, receive, reply } = open(QUOTA_PORT);
  call.mockRejectedValue(new BridgeError(code));
  receive({});
  expect(await reply).toEqual({ type: 'error', reason });
});

it('lets the side panel read the quota only', () => {
  const setup = open(ANTIGRAVITY_PORT, 'sidepanel.html');
  expect(setup.disconnect).toHaveBeenCalledOnce();
  const { call, receive, disconnect } = open(QUOTA_PORT, 'sidepanel.html');
  receive({ op: 'install' });
  expect(disconnect).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
});
