import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientFrame, type Operation, type Turn } from '../../bridge-protocol/index.ts';
import { handler, upstream } from '../transport.ts';

const unexpected = async (): Promise<never> => {
  throw new Error('Unexpected authentication operation');
};
const accounts = {
  signIn: unexpected,
  signOut: unexpected,
  status: unexpected,
  access: async (ref: string) => {
    assert.equal(ref, 'acct');
    return 'test-only';
  },
};
const body: Turn = { model: 'sample', input: [{ role: 'user', content: 'test' }] };
const op: Operation = {
  type: 'request',
  requestId: 'r',
  method: 'responses.stream',
  params: { accountRef: 'acct', body },
};
const signal = () => AbortSignal.timeout(5_000);
const send = async () => {};
const data = (...items: unknown[]) => items.map(i => 'data: ' + JSON.stringify(i) + '\r\n\r\n').join('');
const done = { type: 'response.completed', response: { status: 'completed' } };
const delta = { type: 'response.output_text.delta', delta: '🌊' };
function stream(...events: unknown[]) {
  const bytes = new TextEncoder().encode(data(...events));
  const body = new ReadableStream({
    start(controller) {
      for (const b of bytes) controller.enqueue(Uint8Array.of(b));
      controller.close();
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

test('validates nested tool, image and request fields before dispatch', () => {
  for (const extra of [
    { url: 'https://other.test' },
    { max_output_tokens: 1024 },
    { store: true },
    { headers: {} },
    { input: [{ role: 'system', content: 'x' }] },
    { tools: [{ type: 'web_search' }] },
    { input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'https://example.test/a.png' }] }] },
  ]) {
    assert.equal(
      clientFrame.safeParse({ ...op, params: { accountRef: 'acct', body: { ...body, ...extra } } }).success,
      false,
    );
    assert.throws(() => upstream({ ...body, ...extra }));
  }
});
test('groups function tools for ChatGPT and restores their namespace on replay', () => {
  const tool = { type: 'function', name: 'read', parameters: { type: 'object' }, description: 'Read', strict: false };
  const call = { type: 'function_call', name: 'read', arguments: '{}', call_id: 'c1' };
  const result = upstream({ ...body, input: [...body.input, call], tools: [tool] });
  assert.deepEqual(result.tools, [
    { type: 'namespace', name: 'tabsprite', description: 'TabSprite tools', tools: [tool] },
  ]);
  assert.deepEqual(result.input.at(-1), { ...call, namespace: 'tabsprite' });
});
test('lists visible models in order and sends only whitelisted inference data to the fixed destinations', async () => {
  const transport = handler(accounts, async (url, init) => {
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-only');
    if (init.method === 'GET') {
      assert.equal(url, 'https://api.openai.com/v1/models');
      return Response.json({
        models: [
          {
            slug: 'b',
            display_name: 'B',
            visibility: 'list',
            secret: 'omitted',
            context_window: 272000,
            supported_reasoning_levels: [{ effort: 'low', description: 'omitted' }, { effort: 'high' }],
          },
          { slug: 'hidden', display_name: 'Hidden', visibility: 'hide' },
          { slug: 'a', display_name: 'A', visibility: 'list', context_window: 'new', supported_reasoning_levels: 1 },
        ],
      });
    }
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), { ...body, stream: true, store: false });
    return stream(delta, done);
  });
  const result = await transport(
    { type: 'request', requestId: 'm', method: 'models.list', params: { accountRef: 'acct' } },
    signal(),
    send,
  );
  assert.deepEqual(result, {
    models: [
      { slug: 'b', display_name: 'B', context_window: 272000, efforts: ['low', 'high'] },
      { slug: 'a', display_name: 'A', context_window: undefined, efforts: undefined },
    ],
  });
  let received = '';
  await transport(op, signal(), async (channel, text) => {
    assert.equal(channel, 'sse');
    received += text;
  });
  assert.equal(received, data(delta, done).replaceAll('\r', ''));
});
test('a failed stream drops the error body, and EOF does not signal success', async () => {
  for (const failure of [true, false]) {
    let received = '';
    const transport = handler(accounts, async () =>
      failure ? stream(delta, { type: 'response.failed', response: { error: 'private' } }) : stream(delta),
    );
    await assert.rejects(
      transport(op, signal(), async (_, text) => {
        received += text;
      }),
      { code: failure ? 'response_failed' : 'incomplete_stream' },
    );
    assert.doesNotMatch(received, /private/);
  }
});
test('streams without a Content-Type, as the plan route sends them, and refuses another type', async () => {
  const done = { type: 'response.completed', response: { status: 'completed' } };
  for (const type of [undefined, 'text/html']) {
    const transport = handler(accounts, async () => {
      const response = stream(delta, done);
      response.headers.delete('content-type');
      if (type) response.headers.set('content-type', type);
      return response;
    });
    if (type) await assert.rejects(transport(op, signal(), send), { code: 'incomplete_stream' });
    else await transport(op, signal(), send);
  }
});
test('no retries on 429 or forbidden, bounded retries for 503 only', async () => {
  for (const [status, code, count] of [
    [429, 'http_429', 1],
    [403, 'forbidden', 1],
    [503, 'unavailable', 3],
  ] as const) {
    let n = 0;
    const transport = handler(accounts, async () => {
      n++;
      return new Response('private', { status });
    });
    await assert.rejects(transport(op, signal(), send), { code });
    assert.equal(n, count);
  }
});
