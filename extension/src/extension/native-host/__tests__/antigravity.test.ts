import { afterEach, expect, it, vi } from 'vitest';
import { providersStorage } from '@src/store/settings';
import { ANTIGRAVITY_PORT, QUOTA_PORT } from '@src/ui/antigravity';
import { BridgeError } from '../../../../../packages/bridge-protocol/index';
import { listenForAntigravity } from '../antigravity';
import { NativeHostClient } from '../client';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(name = ANTIGRAVITY_PORT, page = 'options.html#antigravity') {
  const reply = Promise.withResolvers<unknown>();
  const disconnect = vi.fn();
  const call = vi.spyOn(NativeHostClient.prototype, 'call').mockResolvedValue({ installed: false });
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

it.each(['status', 'install', 'signIn'])('passes %s to the host without parameters', async op => {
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

it('refuses anything beside the fixed operations', () => {
  const { call, receive, disconnect } = open();
  receive({ op: 'install', path: '/tmp/agy' });
  expect(disconnect).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
});

it.each([
  ['unavailable', 'host'],
  ['forbidden', 'signature'],
  ['auth_denied', 'signInFailed'],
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
  ['unavailable', 'host'],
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
