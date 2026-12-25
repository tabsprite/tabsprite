import { afterEach, expect, it, vi } from 'vitest';
import { BridgeError, MAX_REPLY } from '../../../../../packages/bridge-protocol/index';
import type { Operation } from '../../../../../packages/bridge-protocol/index';
import { HelperClient } from '../client';
import { probe } from '../probe';
import { planTurn } from '@src/llm/chatgpt';
import { permissionLists } from '@src/ui/manifest-permissions';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('never requests native messaging at install time', () => {
  for (const build of ['product', 'autorun'] as const) {
    const manifest = permissionLists(build);
    expect(manifest.optional_permissions).toContain('nativeMessaging');
    expect(manifest.permissions).not.toContain('nativeMessaging');
  }
});

function native(reply: (request: Operation) => unknown[], helperVersion = '0.2.0') {
  const disconnect = vi.fn();
  const sent: Operation[] = [];
  const connectNative = vi.fn(() => {
    let receive: (data: unknown) => void;
    return {
      onMessage: {
        addListener: (fn: typeof receive) => {
          receive = fn;
        },
      },
      onDisconnect: { addListener: vi.fn() },
      disconnect,
      postMessage: (value: Operation | { type: 'hello' | 'cancel'; capabilities?: string[] }) => {
        if (value.type === 'hello') {
          queueMicrotask(() =>
            receive({
              type: 'hello-ack',
              requestId: 'hello',
              protocol: 1,
              helperVersion,
              capabilities: value.capabilities,
            }),
          );
        } else if (value.type === 'request') {
          sent.push(value);
          const responses = reply(value);
          queueMicrotask(() =>
            responses.forEach(frame => receive({ requestId: value.requestId, ...(frame as object) })),
          );
        }
      },
    };
  });
  const data = {};
  const local = { get: async () => ({ ...data }), set: async (items: object) => void Object.assign(data, items) };
  vi.stubGlobal('chrome', { runtime: { connectNative, getManifest: () => ({ version: '1' }) }, storage: { local } });
  return { disconnect, sent, client: new HelperClient() };
}
function sse(...items: unknown[]) {
  const data = items.map(item => 'data: ' + JSON.stringify(item) + '\n\n').join('');
  const pieces = [data.slice(0, 9), data.slice(9)];
  return [
    ...pieces.map((data, seq) => ({ type: 'stream-chunk', channel: 'sse', seq, data })),
    { type: 'stream-end', count: pieces.length },
  ];
}
const end = { type: 'response.completed', response: { status: 'completed' } };
const call = {
  type: 'function_call',
  id: 'fc_1',
  call_id: 'call_1',
  name: 'report_color',
  namespace: 'tabsprite',
  arguments: '{"color":"red"}',
  status: 'completed',
};
const toolEvents = [
  { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '', status: 'in_progress' } },
  { type: 'response.output_item.done', output_index: 0, item: call },
];

it('gets the helper version from the same handshake as the status check', async () => {
  const { client, sent } = native(() => [
    { type: 'stream-chunk', channel: 'result', seq: 0, data: '{"signedIn":false}' },
    { type: 'stream-end', count: 1 },
  ]);
  await expect(client.call('auth.status', {}, new AbortController().signal)).resolves.toEqual({ signedIn: false });
  expect(client.helperVersion).toBe('0.2.0');
  expect(sent).toHaveLength(1);
});

it('names this Chrome profile to agy, always the same, and not to a helper that does not know profiles', async () => {
  const answer = () => [
    { type: 'stream-chunk', channel: 'result', seq: 0, data: '{"installed":false}' },
    { type: 'stream-end', count: 1 },
  ];
  const signal = new AbortController().signal;
  const { client, sent } = native(answer, '0.1.1');
  await Promise.all([client.call('antigravity.status', {}, signal), client.call('antigravity.install', {}, signal)]);
  const [first, second] = sent.map(op => op.params as { profile?: string });
  expect(first.profile).toMatch(/^[0-9a-f-]{36}$/);
  expect(second).toEqual(first);
  const old = native(answer, '0.1.0');
  await old.client.call('antigravity.status', {}, signal);
  expect(old.sent[0].params).toEqual({});
});

it('opens the sign-in page of agy in this Chrome profile, and no other address', async () => {
  const page = (host: string) =>
    `https://${host}/o/oauth2/auth?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A5000%2Fauth%2Fcallback`;
  const signal = new AbortController().signal;
  const signIn = async (address: string) => {
    const status = '{"installed":true,"version":"1.6.4","signedIn":true}';
    const { client } = native(() => [
      { type: 'stream-chunk', channel: 'authorize', seq: 0, data: address },
      { type: 'stream-chunk', channel: 'result', seq: 1, data: status },
      { type: 'stream-end', count: 2 },
    ]);
    const create = vi.fn(async () => undefined);
    Object.assign(chrome, { tabs: { create } });
    return { result: await client.call('antigravity.signIn', {}, signal).catch(error => error.code), create };
  };
  const good = await signIn(page('accounts.google.com'));
  expect(good.result).toMatchObject({ signedIn: true });
  expect(good.create).toHaveBeenCalledWith({ url: page('accounts.google.com') });
  const bad = await signIn(page('accounts.google.com.example.test'));
  expect(bad.result).toBe('invalid_request');
  expect(bad.create).not.toHaveBeenCalled();
});

it.each([
  ['accounts.google.com', 'verification_required', 'open', 1, 1],
  ['accounts.google.com', 'verification_required', 'closed', 2, 1],
  ['accounts.google.com.example.test', 'invalid_request', 'open', 1, 0],
])(
  'shows a second page of Google only to verify the account: %s, %s, tab %s',
  async (host, code, tab, opened, moved) => {
    const callback = encodeURIComponent('http://localhost:5000/auth/callback');
    const first = `https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=${callback}`;
    const second = `https://${host}/v3/signin/continue?plt=x`;
    const { client } = native(() => [
      { type: 'stream-chunk', channel: 'authorize', seq: 0, data: first },
      { type: 'stream-chunk', channel: 'authorize', seq: 1, data: second },
      { type: 'error', code: 'verification_required' },
    ]);
    const create = vi.fn(async () => ({ id: 7 }));
    const update = vi.fn(async () => {
      if (tab === 'closed') throw new Error('No tab with id: 7.');
    });
    Object.assign(chrome, { tabs: { create, update } });
    await expect(client.call('antigravity.signIn', {}, new AbortController().signal)).rejects.toMatchObject({ code });
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(opened));
    expect(update).toHaveBeenCalledTimes(moved);
    if (moved) expect(update).toHaveBeenCalledWith(7, { url: second, active: true });
  },
);

it('sends the SDK image, validates a namespaced tool call and replays its receipt without headers or item IDs', async () => {
  const { sent, client, disconnect } = native(op => {
    if (op.method !== 'responses.stream') throw new Error();
    const result = op.params.body.input.find(i => 'type' in i && i.type === 'function_call_output');
    if (!result || !('output' in result)) return sse(...toolEvents, end);
    const item = { type: 'message', id: 'm' };
    return sse(
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_text.delta', item_id: 'm', output_index: 0, delta: result.output },
      { type: 'response.output_item.done', output_index: 0, item },
      end,
    );
  });
  await probe(client, 'acct', 'gpt-6-luna', new AbortController().signal);
  expect(sent).toHaveLength(2);
  expect(disconnect).toHaveBeenCalledTimes(2);
  const request = JSON.stringify(sent);
  expect(request).toContain('data:image/png;base64,');
  expect(request).toContain('"role":"developer"');
  expect(request).toContain('"type":"function_call_output"');
  expect(request).not.toMatch(/helper-only|Authorization|headers|max_output_tokens|fc_1|previous_response_id/);
});

it.each(['http_429', 'response_failed'] as const)(
  'stops at %s after a completed tool result even with an environment key',
  async cause => {
    vi.stubEnv('OPENAI_API_KEY', 'test-only-metered-key');
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    const { client, sent } = native(op => {
      if (op.method !== 'responses.stream') throw new Error();
      const replay = op.params.body.input.some(item => 'type' in item && item.type === 'function_call_output');
      if (!replay) return sse(...toolEvents, end);
      return [
        ...(cause === 'response_failed' ? sse(...toolEvents).slice(0, -1) : []),
        { type: 'error', code: 'billing_stop', cause, ...(cause === 'http_429' ? { status: 429 } : {}) },
      ];
    });
    await expect(probe(client, 'acct', 'gpt-6-luna', new AbortController().signal)).rejects.toMatchObject({
      code: cause,
    });
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain('test-only-metered-key');
    expect(network).not.toHaveBeenCalled();
  },
);

it.each(['http_429', 'response_failed'] as const)(
  'propagates %s without retry, fallback or partial tool dispatch',
  async cause => {
    const { client, sent } = native(() => [
      ...(cause === 'response_failed' ? sse(...toolEvents).slice(0, -1) : []),
      { type: 'error', code: 'billing_stop', cause, ...(cause === 'http_429' ? { status: 429 } : {}) },
    ]);
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);
    await expect(probe(client, 'acct', 'gpt-6-luna', new AbortController().signal)).rejects.toMatchObject({
      code: cause,
    });
    expect(sent).toHaveLength(1);
    expect(globalFetch).not.toHaveBeenCalled();
  },
);
it.each(
  [
    [{ type: 'stream-chunk', channel: 'sse', seq: 1, data: 'unexpected' }],
    [{ type: 'stream-chunk', channel: 'sse', seq: 0, data: 'x'.repeat(MAX_REPLY) }],
    [{ type: 'stream-end', count: 0 }],
    [...sse(...toolEvents)],
    [...sse(end).slice(0, -1), { type: 'stream-end', count: 3 }],
    [{ type: 'stream-chunk', channel: 'result', seq: 0, data: '{}' }],
  ].map(reply => ({ reply })),
)('rejects invalid streaming transcript $index', async ({ reply }) => {
  const { client } = native(() => reply);
  await expect(
    client.stream(
      'acct',
      { model: 'model', input: [{ role: 'user', content: 'test' }] },
      new AbortController().signal,
      () => {},
    ),
  ).rejects.toBeInstanceOf(BridgeError);
});
it('rejects cancellation while waiting for an answer and disconnects the port', async () => {
  const { client, disconnect } = native(() => []);
  const controller = new AbortController();
  const waiting = client.call('auth.status', {}, controller.signal);
  await Promise.resolve();
  controller.abort();
  await expect(waiting).rejects.toMatchObject({ code: 'cancelled' });
  expect(disconnect).toHaveBeenCalledTimes(1);
});
it('cannot return a result if the SDK received completion but the port then fails', async () => {
  await expect(
    planTurn(
      'gpt-6-luna',
      async (_body, _signal, emit) => {
        emit('data: ' + JSON.stringify(end) + '\n\n');
        throw new BridgeError('unavailable');
      },
      { system: 'test', messages: [{ role: 'user', content: 'test' }] },
    ),
  ).rejects.toMatchObject({ code: 'unavailable' });
});

it('carries a task on agy both ways, and stops the clock while a call is open', async () => {
  vi.useFakeTimers();
  try {
    const posted: Array<Record<string, unknown>> = [];
    const disconnect = vi.fn();
    let receive!: (data: unknown) => void;
    const connectNative = () => ({
      onMessage: { addListener: (fn: typeof receive) => (receive = fn) },
      onDisconnect: { addListener: vi.fn() },
      disconnect,
      postMessage: (value: Record<string, unknown>) => void posted.push(value),
    });
    const local = { get: async () => ({}), set: async () => undefined };
    vi.stubGlobal('chrome', { runtime: { connectNative, getManifest: () => ({ version: '1' }) }, storage: { local } });
    const events: unknown[] = [];
    const task = {
      model: 'gemini-helium-low',
      instructions: 'x',
      tools: [{ name: 'a', description: '', parameters: {} }],
    };
    const port = new HelperClient().agent(task, new AbortController().signal, e => events.push(e));
    let ended: unknown;
    port.ended.catch(error => (ended = error.code));
    // Sent before the helper has answered: kept, and in order.
    port.send({ type: 'prompt', parts: [{ text: 'go' }] });
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    const capabilities = ['antigravity.run'];
    receive({ type: 'hello-ack', requestId: 'hello', protocol: 1, helperVersion: '0.5.0', capabilities });
    expect(posted.map(p => p.type)).toEqual(['hello', 'request', 'agent-input']);
    const { requestId } = posted[1];
    let seq = 0;
    const chunk = (data: string) => receive({ type: 'stream-chunk', channel: 'agent', requestId, seq: seq++, data });
    const call = { type: 'call', callId: 'c', name: 'a', input: {} };
    const text = JSON.stringify(call) + '\n';
    chunk(text.slice(0, 9));
    expect(events).toEqual([]);
    chunk(text.slice(9));
    expect(events).toEqual([call]);
    // The user takes an hour to answer.
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(ended).toBeUndefined();
    port.send({ type: 'result', callId: 'c', text: 'ok', isError: false });
    await vi.advanceTimersByTimeAsync(301_000);
    expect(ended).toBe('timeout');
    expect(posted.at(-1)).toEqual({ type: 'cancel', requestId });
    expect(disconnect).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
