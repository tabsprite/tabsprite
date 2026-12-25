// Browser-safe contract shared with the Node helper. Keep zod errors inside the parsing process.
import { z } from 'zod';

export const HELPER_ID = 'com.tabsprite.chatgpt';
export const PROTOCOL = 1;
export const MAX_REQUEST = 64 * 1024 * 1024;
export const MAX_REPLY = 768 * 1024;
export const AUTHORIZE = 'https://auth.openai.com/api/accounts/authorize';
export const RESOURCE = 'https://api.openai.com/v1';
export const DIRECT = 'chatgpt.tokens.use.direct';
export const SCOPES = 'openid profile email offline_access resource.invoke ' + DIRECT;
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const issuedClient = z.string().regex(/^oaiapp_[a-zA-Z0-9_-]{1,200}$/);
const label = z.string().trim().min(1).max(128);
/** The address the settings page names an account by. */
export const email = z.email().max(128);
const account = z.strictObject({ accountRef: id, accountLabel: label, canInfer: z.boolean() });
const cli = z.union([
  z.strictObject({ installed: z.literal(false) }),
  // `account` goes only to a request that names a profile: extension 0.3.0 names none and refuses the field.
  z.strictObject({ installed: z.literal(true), version: label, signedIn: z.boolean(), account: email.optional() }),
]);
export const results = {
  'auth.status': z.union([
    z.strictObject({ signedIn: z.literal(false) }),
    account.extend({ signedIn: z.literal(true) }),
  ]),
  'auth.signIn': account,
  'auth.signOut': z.strictObject({ revocationConfirmed: z.boolean() }),
  'models.list': z.strictObject({
    models: z.array(
      z.strictObject({
        slug: label,
        display_name: label,
        context_window: z.int().positive().optional(),
        efforts: z.array(label).optional(),
      }),
    ),
  }),
  'antigravity.status': cli,
  'antigravity.install': cli,
  'antigravity.signIn': cli,
  'antigravity.signOut': cli,
  'antigravity.models': z.strictObject({ models: z.array(z.string().regex(/^[\w.-]{1,64}$/)) }),
  /** What is left of each limit all Gemini models share, from 0 to 1. */
  'antigravity.usage': z.strictObject({
    limits: z.array(
      z.strictObject({
        window: z.enum(['5h', 'weekly']),
        remaining: z.number().min(0).max(1),
        resetsAt: z.iso.datetime().optional(),
      }),
    ),
  }),
};
export type Result = { [K in keyof typeof results]: z.infer<(typeof results)[K]> };

const text = z.string();
const content = z.union([
  text,
  z
    .array(
      z.union([
        z.strictObject({ type: z.literal('input_text'), text }),
        z.strictObject({
          type: z.literal('input_image'),
          image_url: z.string().regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/),
        }),
      ]),
    )
    .min(1),
]);
const name = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const input = z.union([
  z.strictObject({ role: z.literal('user'), content }),
  z.strictObject({ role: z.enum(['developer', 'assistant']), content: text }),
  z.strictObject({ type: z.literal('function_call'), call_id: label, name, arguments: text }),
  z.strictObject({ type: z.literal('function_call_output'), call_id: label, output: content }),
]);
const tool = z.strictObject({
  type: z.literal('function'),
  name,
  description: text,
  parameters: z.record(z.string(), z.unknown()),
  strict: z.literal(false),
});
export const turn = z.strictObject({
  model: label,
  instructions: text.optional(),
  input: z.array(input).min(1),
  tools: z.array(tool).min(1).optional(),
  tool_choice: z.enum(['auto', 'required', 'none']).optional(),
  reasoning: z.strictObject({ effort: label }).optional(),
});
export type Turn = z.infer<typeof turn>;
const target = z.strictObject({ accountRef: id });

// A task `agy` runs with its own loop, using only the tools given here. The helper carries each call to the extension
// and its result back. Nothing in it names a program, a path or a setting.
const image = z.strictObject({
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  data: z.base64(),
});
export const agentTask = z.strictObject({
  model: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/),
  instructions: text.min(1),
  tools: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z][a-z_]{0,31}$/),
        description: text,
        parameters: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1)
    .max(64),
});
export type AgentTask = z.infer<typeof agentTask>;
export const agentInput = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('prompt'),
    parts: z.array(z.union([z.strictObject({ text }), z.strictObject({ image })])).min(1),
  }),
  z.strictObject({ type: z.literal('result'), callId: id, text, isError: z.boolean(), image: image.optional() }),
  /** Ends the turn, not the task: the next prompt continues the same conversation. */
  z.strictObject({ type: z.literal('interrupt') }),
]);
export type AgentInput = z.infer<typeof agentInput>;
const count = z.int().nonnegative();
export const agentEvent = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text }),
  /** Still at work, with nothing to show. */
  z.strictObject({ type: z.literal('thinking') }),
  z.strictObject({ type: z.literal('call'), callId: id, name, input: z.record(z.string(), z.unknown()) }),
  /** The conversation's size after a step of the model, and the model's window, in tokens. */
  z.strictObject({ type: z.literal('context'), used: count, window: z.int().positive() }),
  z.strictObject({
    type: z.literal('turn'),
    /** `limit`: the account's quota is used up. `failed`: `agy` could not go on. `cut`: a limit on the turn's length. */
    end: z.enum(['complete', 'interrupted', 'cut', 'refused', 'limit', 'failed']),
    usage: z.strictObject({ input: count, output: count, cacheRead: count, reasoning: count }).optional(),
  }),
]);
export type AgentEvent = z.infer<typeof agentEvent>;
export const capabilities = [
  'auth.status',
  'auth.signIn',
  'auth.signOut',
  'models.list',
  'responses.stream',
  'antigravity.status',
  'antigravity.install',
  'antigravity.signIn',
  'antigravity.signOut',
  'antigravity.models',
  'antigravity.usage',
  'antigravity.run',
] as const;
export type Capability = (typeof capabilities)[number];
const methods = z
  .array(z.enum(capabilities))
  .max(capabilities.length)
  .refine(a => new Set(a).size === a.length);
/** The Chrome profile whose own sign-in `agy` uses. Extensions before 0.3.1 send none, and share the Mac user's. */
const owner = z.strictObject({ profile: z.uuid().optional() });
const request = z.strictObject({ type: z.literal('request'), requestId: id });
export const operation = z.discriminatedUnion('method', [
  request.extend({ method: z.literal('auth.status'), params: target.partial() }),
  request.extend({ method: z.literal('auth.signIn'), params: target.partial() }),
  request.extend({ method: z.literal('auth.signOut'), params: target }),
  request.extend({ method: z.literal('models.list'), params: target }),
  request.extend({ method: z.literal('responses.stream'), params: target.extend({ body: turn }) }),
  // Only which profile's sign-in to use: neither a path, an address nor a command can come from Chrome.
  request.extend({ method: z.literal('antigravity.status'), params: owner }),
  request.extend({ method: z.literal('antigravity.install'), params: owner }),
  request.extend({ method: z.literal('antigravity.signIn'), params: owner }),
  request.extend({ method: z.literal('antigravity.signOut'), params: owner }),
  request.extend({ method: z.literal('antigravity.models'), params: owner }),
  request.extend({ method: z.literal('antigravity.usage'), params: owner }),
  request.extend({ method: z.literal('antigravity.run'), params: agentTask.extend(owner.shape) }),
]);
export type Operation = z.infer<typeof operation>;
export type PlanOperation = Exclude<Operation, { method: `antigravity.${string}` }>;
export const hello = z.strictObject({
  type: z.literal('hello'),
  requestId: id,
  protocol: z.int().positive(),
  extensionVersion: label,
  capabilities: methods,
});
export const clientFrame = z.union([
  hello,
  operation,
  z.strictObject({ type: z.literal('cancel'), requestId: id }),
  z.strictObject({ type: z.literal('agent-input'), requestId: id, input: agentInput }),
]);

const failure = z.enum([
  'version_mismatch',
  'unsupported_capability',
  'invalid_request',
  'too_large',
  'cancelled',
  'timeout',
  'auth_required',
  'auth_denied',
  'verification_required',
  'account_mismatch',
  'grant_missing',
  'forbidden',
  'unavailable',
  'incomplete_stream',
  'upstream_error',
  'internal_error',
]);
const error = z.strictObject({
  type: z.literal('error'),
  requestId: id,
  upstreamCode: label.optional(),
  upstreamRequestId: label.optional(),
});
const issue = z.union([
  error.extend({ code: z.literal('billing_stop'), cause: z.literal('http_429'), status: z.literal(429) }),
  error.extend({ code: z.literal('billing_stop'), cause: z.literal('response_failed') }),
  error.extend({ code: failure, status: z.int().min(100).max(599).optional() }),
]);
export const helperFrame = z.union([
  z.strictObject({
    type: z.literal('hello-ack'),
    requestId: id,
    protocol: z.literal(PROTOCOL),
    helperVersion: label,
    capabilities: methods,
  }),
  z.strictObject({
    type: z.literal('stream-chunk'),
    requestId: id,
    seq: z.int().nonnegative(),
    channel: z.enum(['authorize', 'result', 'sse', 'agent']),
    data: text.min(1),
  }),
  z.strictObject({ type: z.literal('stream-end'), requestId: id, count: z.int().nonnegative() }),
  issue,
]);
export type HelperFrame = z.infer<typeof helperFrame>;
export type Channel = Extract<HelperFrame, { type: 'stream-chunk' }>['channel'];
export type Failure = z.infer<typeof failure>;
export type StopCause = Extract<HelperFrame, { code: 'billing_stop' }>['cause'];

// Never carry upstream exceptions or arbitrary text across the port.
export class BridgeError extends Error {
  readonly code: Failure | StopCause;
  constructor(code: Failure | StopCause) {
    super(code);
    this.code = code;
  }
}

const authorization = z.strictObject({
  client_id: z.union([z.literal('dynamic_agent_client'), issuedClient]),
  agent_name_hint: z.literal('TabSprite').optional(),
  ext_agent_host_id: z.string().regex(/^urn:uuid:[a-f0-9-]{36}$/),
  response_type: z.literal('code'),
  redirect_uri: z
    .string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/auth\/callback$/)
    .refine(s => URL.canParse(s)),
  scope: z.literal(SCOPES),
  resource: z.literal(RESOURCE),
  state: id,
  nonce: id,
  code_challenge_method: z.literal('S256'),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export function checkAuthorization(value: string, returning: boolean): boolean {
  if (!value.startsWith(AUTHORIZE + '?') || value.includes('#') || value.length > 4096) return false;
  const params = new URL(value).searchParams;
  const parsed = authorization.safeParse(Object.fromEntries(params));
  return (
    parsed.success &&
    params.size === Object.keys(parsed.data).length &&
    (parsed.data.client_id === 'dynamic_agent_client') === !returning &&
    !!parsed.data.agent_name_hint === !returning
  );
}

/** The address `agy` signs in at: Google's own page, which answers to `agy` on this computer and to nobody else. */
export function checkGoogleAuthorization(value: string): boolean {
  if (!/^https:\/\/accounts\.google\.com\/o\/oauth2\/(v2\/)?auth\?[^#\s]+$/.test(value) || value.length > 4096) return false;
  const params = new URL(value).searchParams;
  const callback = params.getAll('redirect_uri');
  return (
    callback.length === 1 &&
    /^http:\/\/(localhost|127\.0\.0\.1):[1-9]\d{0,4}\/[\w/-]*$/.test(callback[0]) &&
    params.get('response_type') === 'code'
  );
}

/** The page on which Google has the user verify an account before `agy` may use it. */
export function checkGoogleVerification(value: string): boolean {
  return value.length <= 4096 && /^https:\/\/accounts\.google\.com\/(v3\/)?signin\/[\w/-]+\?[^#\s]+$/.test(value);
}

// The helper parses upstream bytes. The client independently checks that even a
// syntactically clean port close cannot turn a partial model turn into success.
export class Events {
  #buffer = '';
  completed = false;
  /** The latest event's type, for diagnostics. */
  last: unknown;
  *push(text: string) {
    this.#buffer += text;
    if (this.#buffer.length > 8 * 1024 * 1024) throw new BridgeError('too_large');
    for (;;) {
      const separator = /\r?\n\r?\n/.exec(this.#buffer);
      if (!separator) break;
      const block = this.#buffer.slice(0, separator.index);
      this.#buffer = this.#buffer.slice(separator.index + separator[0].length);
      const data = block
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      if (data === '[DONE]') {
        if (!this.completed) throw new BridgeError('incomplete_stream');
        continue;
      }
      const event = JSON.parse(data);
      this.last = event?.type;
      if (this.completed) throw new BridgeError('incomplete_stream');
      if (event?.type === 'response.failed') throw new BridgeError('response_failed');
      if (event?.type === 'error') throw new BridgeError('upstream_error');
      if (typeof event?.type !== 'string' || event.type === 'response.incomplete')
        throw new BridgeError('incomplete_stream');
      if (event.type === 'response.completed') {
        if (event.response?.status !== 'completed') throw new BridgeError('incomplete_stream');
        this.completed = true;
      }
      yield block + '\n\n';
    }
  }
  finish() {
    if (!this.completed || this.#buffer.trim()) throw new BridgeError('incomplete_stream');
  }
}
