// Adapt the existing Responses SDK to a token-free transport. No Chrome APIs or
// provider keys. Hold the result until the host confirms the stream's last frame.
import { BridgeError, RESOURCE, turn } from '../../../packages/bridge-protocol/index';
import type { Turn } from '../../../packages/bridge-protocol/index';
import { createModel } from './providers';
import { streamTurn } from './stream';
import type { TurnRequest } from './stream';

type Transport = (body: Turn, signal: AbortSignal, emit: (data: string) => void) => Promise<void>;

function project(model: string, value: string): Turn {
  const request = JSON.parse(value);
  if (request.model !== model || !Array.isArray(request.input)) throw new BridgeError('invalid_request');
  const input = request.input.map((item: Record<string, unknown>) => {
    if (item.type === 'function_call') {
      return { type: item.type, name: item.name, call_id: item.call_id, arguments: item.arguments };
    }
    if (item.role === 'system' || item.role === 'developer' || item.role === 'assistant') {
      const content = Array.isArray(item.content)
        ? item.content
            .map(part => {
              if (!['input_text', 'output_text'].includes(part.type) || typeof part.text !== 'string')
                throw new BridgeError('invalid_request');
              return part.text;
            })
            .join('')
        : item.content;
      return { role: item.role === 'system' ? 'developer' : item.role, content };
    }
    if (item.role === 'user') return { role: item.role, content: item.content };
    return item;
  });
  const result = turn.safeParse({
    model,
    input,
    instructions: request.instructions,
    tools: request.tools,
    tool_choice: request.tool_choice,
    reasoning: request.reasoning?.effort ? { effort: request.reasoning.effort } : undefined,
  });
  if (!result.success) throw new BridgeError('invalid_request');
  return result.data;
}

export async function planTurn(
  model: string,
  transport: Transport,
  request: Omit<TurnRequest, 'chat' | 'retry' | 'fallback'>,
) {
  const controller = new AbortController();
  let finished: Promise<void> | undefined;
  let fault: BridgeError | undefined;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (finished || String(url) !== RESOURCE + '/responses' || init?.method !== 'POST' || typeof init.body !== 'string')
      throw new BridgeError('invalid_request');
    const body = project(model, init.body);
    const signal = AbortSignal.any([controller.signal, ...(init.signal ? [init.signal] : [])]);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>(
      {
        start(out) {
          finished = transport(body, signal, text => {
            if ((out.desiredSize ?? 0) <= 0) throw new BridgeError('too_large');
            out.enqueue(encoder.encode(text));
          })
            .then(() => out.close())
            .catch(error => {
              fault = error instanceof BridgeError ? error : new BridgeError('unavailable');
              out.error(fault);
            });
        },
        cancel() {
          controller.abort();
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 8 * 1024 * 1024 }),
    );
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
  // A fixed placeholder prevents SDK environment lookup. No headers cross the bridge.
  const chat = createModel({ kind: 'openai', modelName: model, apiKey: 'local-host-only' }, { fetch });
  try {
    const result = await streamTurn({ ...request, chat, retry: { attempts: 1, baseMs: 0, maxMs: 0 }, fallback: false });
    await finished;
    if (fault) throw fault;
    if (!finished || result.error || result.finish === 'aborted') throw new BridgeError('upstream_error');
    return result;
  } finally {
    controller.abort();
  }
}
