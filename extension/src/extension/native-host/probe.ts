import { planTurn } from '@src/llm/chatgpt';
import type { ModelMessage } from '@src/llm';
import { BridgeError } from '../../../../packages/bridge-protocol/index';
import type { NativeHostClient } from './client';

// The tests of a model use only a synthetic red square and a tool with no browser effects.
const RED = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4YGCAFTEMLQkA2ntMAeuWKpoAAAAASUVORK5CYII=';
const tools = {
  report_color: {
    description: 'Report the color of the square.',
    parameters: {
      type: 'object',
      properties: { color: { type: 'string' } },
      required: ['color'],
      additionalProperties: false,
    },
  },
};
const SYSTEM = 'Call report_color once. After receiving a tool result, reply with only its exact text.';
const ASK = 'Use report_color with the single English color word for this square.';
const isRed = (input: unknown) => (input as { color?: string })?.color?.toLowerCase() === 'red';
const newReceipt = () => crypto.randomUUID().slice(0, 8);

export async function probe(client: NativeHostClient, accountRef: string, model: string, signal: AbortSignal) {
  const selection = Object.freeze({ accountRef, model });
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: ASK },
        { type: 'file', data: RED, mediaType: 'image/png' },
      ],
    },
  ];
  const execute = (toolChoice: 'auto' | 'none') =>
    planTurn(selection.model, (body, abort, emit) => client.stream(selection.accountRef, body, abort, emit), {
      system: SYSTEM,
      messages,
      tools,
      toolChoice,
      signal,
    });
  const first = await execute('auto');
  const call = first.toolCalls[0];
  if (first.toolCalls.length !== 1 || call.invalid || call.toolName !== 'report_color' || !isRed(call.input))
    throw new BridgeError('upstream_error');
  const receipt = newReceipt();
  const { toolCallId, toolName, input } = call;
  messages.push(
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName, input }] },
    {
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId, toolName, output: { type: 'text', value: receipt } }],
    },
  );
  signal.throwIfAborted();
  const second = await execute('none');
  if (second.toolCalls.length || second.text.trim() !== receipt) throw new BridgeError('upstream_error');
}

/** The same test as one small task on `agy`, at Low: it has to see the picture, call the tool and read its result. */
export async function probeAgy(client: NativeHostClient, model: string, signal: AbortSignal) {
  const over = new AbortController();
  const answer = Promise.withResolvers<void>();
  const wrong = () => answer.reject(new BridgeError('upstream_error'));
  const receipt = newReceipt();
  let called = false;
  let said = '';
  const task = {
    model: `${model}-low`,
    instructions: SYSTEM,
    tools: Object.entries(tools).map(([name, tool]) => ({ name, ...tool })),
  };
  const port = client.agent(task, AbortSignal.any([signal, over.signal]), event => {
    if (event.type === 'text') said += event.text;
    else if (event.type === 'call') {
      if (called || event.name !== 'report_color' || !isRed(event.input)) return wrong();
      called = true;
      said = '';
      port.send({ type: 'result', callId: event.callId, text: receipt, isError: false });
    } else if (event.type === 'turn') {
      if (event.end === 'limit') answer.reject(new BridgeError('http_429'));
      else if (called && event.end === 'complete' && said.includes(receipt)) answer.resolve();
      else wrong();
    }
  });
  port.send({ type: 'prompt', parts: [{ text: ASK }, { image: { mimeType: 'image/png', data: RED } }] });
  try {
    await Promise.race([answer.promise, port.ended]);
  } finally {
    port.ended.catch(() => undefined);
    over.abort();
  }
}
