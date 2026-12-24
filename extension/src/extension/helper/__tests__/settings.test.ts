import { afterEach, expect, it, vi } from 'vitest';
import { CHATGPT_PORT } from '@src/ui/chatgpt';
import { BridgeError } from '../../../../../packages/bridge-protocol/index';
import { HelperClient } from '../client';
import { listenForChatGPT } from '../index';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const key = 'tabsprite.chatgpt.registration';
const settings = { id: 'local', url: 'chrome-extension://local/options.html#chatgpt', frameId: 0 };

function open(sender = settings, granted = true, saved: string | undefined = 'mine') {
  const disconnect = vi.fn();
  const reply = Promise.withResolvers<unknown>();
  const set = vi.fn();
  const contains = vi.fn(async () => granted);
  const call = vi.spyOn(HelperClient.prototype, 'call').mockResolvedValue({ signedIn: false });
  let receive!: (value: unknown) => void;
  const port = {
    name: CHATGPT_PORT,
    sender,
    disconnect,
    postMessage: reply.resolve,
    onDisconnect: { addListener: vi.fn() },
    onMessage: {
      addListener: (fn: typeof receive) => {
        receive = fn;
      },
    },
  };
  vi.stubGlobal('chrome', {
    runtime: {
      connectNative: vi.fn(),
      id: settings.id,
      getURL: (path: string) => 'chrome-extension://local' + path,
      onConnect: { addListener: (listener: (p: typeof port) => void) => listener(port) },
    },
    permissions: { contains },
    storage: { local: { get: async () => (saved ? { [key]: saved } : {}), set } },
  });
  listenForChatGPT();
  return { disconnect, set, contains, call, receive, reply: reply.promise };
}

it.each([{ id: 'other' }, { frameId: 1 }, { url: settings.url.replace('options.html', 'options.html.fake') }])(
  'rejects connections from outside top-level settings %j',
  patch => {
    const { disconnect, contains, receive } = open({ ...settings, ...patch });
    expect(disconnect).toHaveBeenCalledOnce();
    expect(receive).toBeUndefined();
    expect(contains).not.toHaveBeenCalled();
  },
);

it('checks the optional permission before contacting the helper', async () => {
  const { receive, reply, call, contains } = open(settings, false);
  receive({ op: 'status' });
  expect(await reply).toEqual({ type: 'error', reason: 'helper' });
  expect(contains).toHaveBeenCalledWith({ permissions: ['nativeMessaging'] });
  expect(call).not.toHaveBeenCalled();
});

it('rejects arbitrary prompts even from settings', () => {
  const { receive, disconnect, contains } = open();
  receive({ op: 'probe', accountRef: 'mine', model: 'test', input: 'override' });
  expect(disconnect).toHaveBeenCalledOnce();
  expect(contains).not.toHaveBeenCalled();
});

it.each(['version_mismatch', 'unsupported_capability'] as const)(
  'suggests updating the helper for %s without retrying sign-in',
  async code => {
    const { receive, reply, call } = open();
    call.mockRejectedValue(new BridgeError(code));
    receive({ op: 'status' });
    expect(await reply).toEqual({ type: 'error', reason: 'update' });
    expect(call).toHaveBeenCalledOnce();
  },
);

it('checks the saved registration and refuses a different active account', async () => {
  const { call, set, receive, reply } = open();
  call.mockResolvedValue({ signedIn: true, accountRef: 'other', accountLabel: 'ChatGPT 2', canInfer: true });
  receive({ op: 'status' });
  expect(await reply).toEqual({ type: 'error', reason: 'denied' });
  expect(call).toHaveBeenCalledWith('auth.status', { accountRef: 'mine' }, expect.any(AbortSignal));
  expect(set).not.toHaveBeenCalled();
});

it('does not take over the account another profile signed in to', async () => {
  const { call, set, receive, reply } = open(settings, true, '');
  call.mockResolvedValue({ signedIn: true, accountRef: 'other', accountLabel: 'ChatGPT 1', canInfer: true });
  receive({ op: 'status' });
  expect(await reply).toMatchObject({ type: 'status', status: { signedIn: false }, registered: false });
  expect(set).not.toHaveBeenCalled();
});

it.each([{ op: 'signOut' }, { op: 'models' }, { op: 'probe', model: 'test' }])(
  'blocks stale settings commands before sending %j to the helper',
  async cmd => {
    const { call, receive, reply } = open();
    receive({ ...cmd, accountRef: 'old' });
    expect(await reply).toEqual({ type: 'error', reason: 'denied' });
    expect(call).not.toHaveBeenCalled();
  },
);

it.each([
  ['signIn', { accountRef: 'mine' }, { type: 'error', reason: 'denied' }],
  ['signInOther', {}, { type: 'status', registered: true }],
])('%s decides whether another account may replace the saved one', async (op, params, expected) => {
  const { call, set, receive, reply } = open();
  call.mockResolvedValue({ accountRef: 'other', accountLabel: 'ChatGPT 2', canInfer: true });
  receive({ op });
  expect(await reply).toMatchObject(expected);
  expect(call).toHaveBeenCalledWith('auth.signIn', params, expect.any(AbortSignal));
  expect(set.mock.calls).toEqual(op === 'signInOther' ? [[{ [key]: 'other' }]] : []);
});

it('asks for a reload when the granted permission has not reached the worker', async () => {
  const { receive, reply, call } = open();
  Reflect.deleteProperty(chrome.runtime, 'connectNative');
  receive({ op: 'status' });
  expect(await reply).toEqual({ type: 'error', reason: 'reload' });
  expect(call).not.toHaveBeenCalled();
});
