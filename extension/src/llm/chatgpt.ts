// Adapt the existing Responses SDK to a token-free transport. No Chrome APIs or
// provider keys.
import { BridgeError, RESOURCE, turn } from '../../../packages/bridge-protocol/index';
import type { Turn } from '../../../packages/bridge-protocol/index';
import { PLAN } from './plan';
import { createModel } from './providers';
import { streamTurn } from './stream';
import type { TurnRequest } from './stream';

export type Transport = (body: Turn, signal: AbortSignal, emit: (data: string) => void) => Promise<void>;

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

/**
 * A reply's event without the namespace the helper puts the tools in. The SDK would keep it with each call in the
 * conversation, and send it to a provider that has no such namespace once the user changes the model.
 */
function withoutNamespace(block: string): string {
  if (!block.includes('"namespace"')) return block;
  return block.replace(
    /^data:(.*)$/gm,
    (_, data: string) =>
      'data: ' +
      JSON.stringify(
        JSON.parse(data, (key, value) => (key === 'namespace' && value === 'tabsprite' ? undefined : value)),
      ),
  );
}

/**
 * The fetch a plan model's client uses: each request goes to the helper as a projected body, and the reply streams back.
 * The stream closes only once the helper confirmed its last frame, so a cut reply is an error and releases no tool call.
 */
export function planFetch(model: string, transport: Transport): typeof fetch {
  return async (url, init) => {
    if (String(url) !== RESOURCE + '/responses' || init?.method !== 'POST' || typeof init.body !== 'string')
      throw new BridgeError('invalid_request');
    const body = project(model, init.body);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, ...(init.signal ? [init.signal] : [])]);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>(
      {
        start(out) {
          void transport(body, signal, text => {
            if ((out.desiredSize ?? 0) <= 0) throw new BridgeError('too_large');
            out.enqueue(encoder.encode(withoutNamespace(text)));
          })
            .then(() => out.close())
            .catch(error => out.error(error));
        },
        cancel() {
          controller.abort();
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 8 * 1024 * 1024 }),
    );
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
}

/** One turn outside a run, for the connection test: no retry, and a failure keeps the helper's own code. */
export async function planTurn(
  model: string,
  transport: Transport,
  request: Omit<TurnRequest, 'chat' | 'retry' | 'fallback'>,
) {
  let fault: BridgeError | undefined;
  const fetch = planFetch(model, (body, signal, emit) =>
    transport(body, signal, emit).catch(error => {
      fault = error instanceof BridgeError ? error : new BridgeError('unavailable');
      throw fault;
    }),
  );
  const chat = createModel({ kind: PLAN, modelName: model }, { fetch });
  const result = await streamTurn({ ...request, chat, retry: { attempts: 1, baseMs: 0, maxMs: 0 }, fallback: false });
  if (fault) throw fault;
  if (result.error || result.finish === 'aborted') throw new BridgeError('upstream_error');
  return result;
}
