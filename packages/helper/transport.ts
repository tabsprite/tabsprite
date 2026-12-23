import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { BridgeError, RESOURCE, turn, Events } from '../bridge-protocol/index.ts';
import type { PlanOperation } from '../bridge-protocol/index.ts';
import type { Handler, Send } from './port.ts';
import type { Accounts } from './accounts.ts';
import { log, word } from './log.ts';

const catalog = z.object({
  models: z.array(
    z.object({
      visibility: z.string().optional(),
      slug: z.string(),
      display_name: z.string(),
      // The plan's own limits, which can be below the API's. Left out when they do not read.
      context_window: z.int().positive().optional().catch(undefined),
      supported_reasoning_levels: z
        .array(z.object({ effort: z.string() }))
        .optional()
        .catch(undefined),
    }),
  ),
});

export function upstream(value: unknown) {
  const { tools, input, ...fields } = turn.parse(value);
  return {
    ...fields,
    store: false,
    stream: true,
    input: input.map(item =>
      'type' in item && item.type === 'function_call' ? { ...item, namespace: 'tabsprite' } : item,
    ),
    ...(tools ? { tools: [{ type: 'namespace', name: 'tabsprite', description: 'TabSprite tools', tools }] } : {}),
  };
}

async function forward(response: Response, send: Send, signal: AbortSignal) {
  const type = response.headers.get('content-type')?.split(';')[0].trim();
  // The plan route streams without a Content-Type. Events checks the content either way.
  if (!response.body || (type && type !== 'text/event-stream')) {
    log('not_a_stream', { status: response.status, type: type?.replace('/', '.') });
    throw new BridgeError('incomplete_stream');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const events = new Events();
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      for (const block of events.push(decoder.decode(value, { stream: true }))) {
        await send('sse', block);
      }
    }
    decoder.decode();
    events.finish();
  } catch (error) {
    log('stream_refused', { last: word(events.last), completed: events.completed });
    throw error;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function handler(
  accounts: Pick<Accounts, 'access' | 'signIn' | 'signOut' | 'status'>,
  request: typeof fetch = fetch,
): Handler<PlanOperation> {
  return async (op, signal, send) => {
    const ref = op.params.accountRef;
    switch (op.method) {
      case 'auth.status':
        return accounts.status(ref, signal);
      case 'auth.signIn':
        return accounts.signIn(ref, signal, send);
      case 'auth.signOut':
        return accounts.signOut(op.params.accountRef, signal);
    }
    const body = op.method === 'responses.stream' ? JSON.stringify(upstream(op.params.body)) : undefined;
    for (let attempt = 0; ; attempt++) {
      const token = await accounts.access(op.params.accountRef, signal);
      signal.throwIfAborted();
      const response = await request(RESOURCE + (body ? '/responses' : '/models'), {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        body,
        signal,
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json', Accept: 'text/event-stream' } : {}),
        },
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        log('upstream_refused', {
          status: response.status,
          error: word(data?.error?.code),
          param: word(data?.error?.param),
        });
        switch (response.status) {
          case 429:
            throw new BridgeError('http_429');
          case 403:
            throw new BridgeError('forbidden');
          case 401:
            throw new BridgeError('auth_required');
          case 503:
            if (attempt >= 2) throw new BridgeError('unavailable');
            await delay(250 * 2 ** attempt, undefined, { signal });
            continue;
          default:
            throw new BridgeError('upstream_error');
        }
      }
      if (!body) {
        const { models } = catalog.parse(await response.json());
        return {
          models: models
            .filter(m => m.visibility === 'list')
            .map(({ slug, display_name, context_window, supported_reasoning_levels }) => ({
              slug,
              display_name,
              context_window,
              efforts: supported_reasoning_levels?.map(level => level.effort),
            })),
        };
      }
      return forward(response, send, signal);
    }
  };
}
