import { planTurn } from '@src/llm/chatgpt';
import type { ModelMessage } from '@src/llm';
import { BridgeError } from '../../../../packages/bridge-protocol/index';
import type { NativeHostClient } from './client';

// The probe uses only a synthetic red square and a tool with no browser effects.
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

export async function probe(client: NativeHostClient, accountRef: string, model: string, signal: AbortSignal) {
  const selection = Object.freeze({ accountRef, model });
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Use report_color with the single English color word for this square.' },
        { type: 'file', data: RED, mediaType: 'image/png' },
      ],
    },
  ];
  const execute = (toolChoice: 'auto' | 'none') =>
    planTurn(selection.model, (body, abort, emit) => client.stream(selection.accountRef, body, abort, emit), {
      system: 'Call report_color once. After receiving a tool result, reply with only its exact text.',
      messages,
      tools,
      toolChoice,
      signal,
    });
  const first = await execute('auto');
  const call = first.toolCalls[0];
  if (
    first.toolCalls.length !== 1 ||
    call.invalid ||
    call.toolName !== 'report_color' ||
    (call.input as { color?: string })?.color?.toLowerCase() !== 'red'
  )
    throw new BridgeError('upstream_error');
  const receipt = crypto.randomUUID().slice(0, 8);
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
