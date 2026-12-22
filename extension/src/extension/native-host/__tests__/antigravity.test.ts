import { afterEach, expect, it, vi } from 'vitest';
import { providersStorage } from '@src/store/settings';
import { ANTIGRAVITY_PORT } from '@src/ui/antigravity';
import { BridgeError } from '../../../../../packages/bridge-protocol/index';
import { listenForAntigravity } from '../antigravity';
import { NativeHostClient } from '../client';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open() {
  const reply = Promise.withResolvers<unknown>();
  const disconnect = vi.fn();
  const call = vi.spyOn(NativeHostClient.prototype, 'call').mockResolvedValue({ installed: false });
  let receive!: (value: unknown) => void;
  let close!: () => void;
  const port = {
    name: ANTIGRAVITY_PORT,
    sender: { id: 'local', url: 'chrome-extension://local/options.html#antigravity', frameId: 0 },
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
