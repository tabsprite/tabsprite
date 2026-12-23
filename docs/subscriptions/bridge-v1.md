# Native messaging protocol v1

[ADR 0001](adr-0001-helper.md) defines the trust boundary. The service worker is
the client. The helper serves five operations for the ChatGPT
plan, four that [set up `agy`](#antigravity-setup) and one that [runs a task on it](#antigravity-tasks).
Neither side can send credentials or arbitrary HTTP requests. Only a task on `agy` can ask for
browser tools, and only those its request named.

## Framing and connection

Use [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
over `runtime.connectNative`. Register exact `chrome-extension://<id>/` origins and
check the caller origin at launch. Only the extension service worker owns the port.
Validate the source and operation of each UI command before forwarding it.

- Read a native-endian unsigned 32-bit byte count, then exactly that many UTF-8
  bytes containing one JSON object. The count excludes its own four bytes. Handle
  partial reads and multiple frames per read. Use binary stdio on Windows.
- Reject zero, oversized or truncated frames, invalid UTF-8 and invalid JSON.
  Enforce limits before allocation. Client to helper is at most 64 MiB per frame.
  Helper to client is at most **768 KiB** per frame, below Chrome's 1 MiB limit.
  Measure the serialized envelope including JSON escaping. Reject oversized
  client requests locally. Never truncate a conversation or image.
- stdout carries frames only. Use strict Zod schemas on both ends, including
  reconstructed results. Never log bodies, authorization URLs, account details,
  tokens, raw errors or validation input.
- Close after the last request settles. No heartbeat or keepalive. Losing the port
  aborts all work, releases listeners and locks, and fails pending requests. The
  next connection starts with a new handshake. Never replay in-flight requests.

## Wire types

All fields are required unless marked optional. Omit absent fields. Use 1–64 ASCII
letters, digits, underscores or hyphens for `requestId` and `accountRef`. A request
ID is unique within its connection, including the handshake. Account references
are scoped to the helper installation and the registration described in the
[run contract](run-contract.md).

```ts
type Account = { accountRef: string; accountLabel: string; canInfer: boolean };
type Status = { signedIn: false } | ({ signedIn: true } & Account);
type Target = { accountRef: string };

type Content =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string };
type Input =
  | { role: 'user'; content: string | Content[] }
  | { role: 'developer' | 'assistant'; content: string }
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string | Content[] };
type FunctionTool = {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict: false;
};
type Turn = {
  model: string;
  instructions?: string;
  input: Input[];
  tools?: FunctionTool[];
  tool_choice?: 'auto' | 'required' | 'none';
  reasoning?: { effort: string };
};

type Params = {
  'auth.status': Partial<Target>;
  'auth.signIn': Partial<Target>;
  'auth.signOut': Target;
  'models.list': Target;
  'responses.stream': Target & { body: Turn };
};
type Capability = keyof Params;
type Result = {
  'auth.status': Status;
  'auth.signIn': Account;
  'auth.signOut': { revocationConfirmed: boolean };
  'models.list': { models: { slug: string; display_name: string; context_window?: number; efforts?: string[] }[] };
};

type Failure =
  | 'version_mismatch' | 'unsupported_capability' | 'invalid_request' | 'too_large'
  | 'cancelled' | 'timeout' | 'auth_required' | 'auth_denied' | 'account_mismatch'
  | 'grant_missing' | 'forbidden' | 'unavailable' | 'incomplete_stream'
  | 'upstream_error' | 'internal_error';

type ClientFrame = { requestId: string } & (
  | { type: 'hello'; protocol: 1; extensionVersion: string; capabilities: Capability[] }
  | { [K in Capability]: { type: 'request'; method: K; params: Params[K] } }[Capability]
  | { type: 'cancel' }
);
type HelperFrame = { requestId: string } & (
  | { type: 'hello-ack'; protocol: 1; helperVersion: string; capabilities: Capability[] }
  | { type: 'stream-chunk'; seq: number; channel: 'authorize' | 'result' | 'sse'; data: string }
  | { type: 'stream-end'; count: number }
  | ({
      type: 'error';
      upstreamCode?: string;
      upstreamRequestId?: string;
    } & (
      | { code: 'billing_stop'; cause: 'http_429'; status: 429 }
      | { code: 'billing_stop'; cause: 'response_failed' }
      | { code: Failure; status?: number }
    ))
);
```

## Exchange rules

1. Send `hello` first. Answer once with `hello-ack` on the same ID and the intersection
   of supported capabilities. Use protocol 1 only. Product versions are diagnostic.
   On version mismatch send `version_mismatch` and close. Reject a second handshake
   or ordinary traffic before negotiation. Reject a method outside the negotiated
   set with `unsupported_capability` before any side effect. A change to required
   fields or existing message semantics needs a new protocol version. A new
   capability does not: a client names only the one it is about to use, and a helper
   that does not know it closes the connection before any side effect.
2. A request ID correlates one method, zero or more chunks and exactly one terminal
   `stream-end` or `error` while connected. IDs may interleave. Count chunks per ID
   from `seq: 0`, increment by one across channels and require `count` to match.
   Sequence numbers and counts are nonnegative safe integers. Close on malformed
   frames, duplicate requests, unknown reply IDs, gaps, repetitions or a second
   terminal message. Fail affected work without releasing pending tools.
3. Split large output across chunks at Unicode scalar boundaries until **each**
   serialized frame fits. For a unary result, concatenate `result` data for that ID
   and parse once as the method's `Result` at end. Cap assembled JSON at 64 MiB.
   Reject an unexpected channel, missing result or mismatched method payload.
   For SSE, feed `sse` data incrementally to the SDK. Chunk boundaries have no
   event meaning. Bound buffered partial events and pending writes, respect stream
   backpressure and abort on overflow.
4. `cancel` names an existing request. Abort its fetch, timers or pending sign-in
   and return `cancelled` if still open. A late cancel is a no-op. After local
   cancellation discard any racing chunks and result until the terminal frame or
   disconnect. Do not undo a committed sign-out or credential rotation. After
   an ambiguous account operation, refresh status before using the account.
5. Apply finite handshake, OAuth, request and stream-idle deadlines. On timeout
   cancel the request and close an unresponsive port. On malformed input with no
   trustworthy ID, close without echoing any of it.

Example exchange, one JSON body per line in transmission order. The first two
frames negotiate just the status operation for this client.

```jsonl
{"type":"hello","requestId":"h","protocol":1,"extensionVersion":"0.3.0","capabilities":["auth.status"]}
{"type":"hello-ack","requestId":"h","protocol":1,"helperVersion":"0.1.0","capabilities":["auth.status"]}
{"type":"request","requestId":"r1","method":"auth.status","params":{}}
{"type":"stream-chunk","requestId":"r1","seq":0,"channel":"result","data":"{\"signedIn\":false}"}
{"type":"stream-end","requestId":"r1","count":1}
```

## Account operations

- `auth.status` reads the selected account or the active one when omitted. Return
  `signedIn: false` if unavailable. Never substitute a different registration.
- `auth.signIn` starts a new registration when the reference is absent and
  reauthorizes that exact registration otherwise. Settings must initiate it
  through **Continue with ChatGPT**. Before the result, send exactly one
  `authorize` chunk containing a token-free URL for the extension to open.
  The client accepts only `https://auth.openai.com/api/accounts/authorize`,
  no userinfo or fragment, the exact loopback redirect pattern below and
  allowlisted OAuth parameters without duplicates. Omit `id_token_hint` in v1
  so a retained ID token cannot cross the bridge. Returning users may see the
  account selector again.
- `auth.signOut` blocks further requests for that account, attempts remote
  revocation and clears local tokens even if confirmation fails. Keep the
  registration mapping for later sign-in. If `revocationConfirmed` is false,
  tell the user at the computer. Never report confirmed revocation on local
  deletion alone.

Follow [registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).
Persist a stable opaque [host ID](https://developers.openai.com/siwc/token-sharing-open-source)
before first use. Register with `dynamic_agent_client` and `agent_name_hint=TabSprite`.
Exchange using the issued client ID. Reuse it on return and omit the name hint.
Bind a temporary `http://127.0.0.1:<port>/auth/callback` before opening the browser.
Use the identical callback URI for exchange. Request the six scopes `openid`,
`profile`, `email`, `offline_access`, `resource.invoke` and `chatgpt.tokens.use.direct`
for `https://api.openai.com/v1`. Use fresh state, nonce and PKCE S256 for each attempt.
Keep the verifier, callback handling, exchange and tokens inside the helper.
Close the listener on every exit path.

Validate state, callback identity, ID token signature, issuer, audience, expiry,
nonce and returning subject before replacing credentials. Require the token
response's `chatgpt.tokens.use.direct` grant for `canInfer`. A valid identity without
the grant remains signed in with inference disabled. For both data operations
verify a matching active registration and grant before contacting the API.

Keep credentials in protected OS storage or atomically replaced owner-only files
(`0600` on macOS). [Account and session rules](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
require serializing refreshes across processes. Lock by registration, re-read the
latest record, refresh only if still needed and commit the rotated set together.
A refresh with no usable answer, as when offline, keeps the session. If the token was
spent after all, the next attempt gets `refresh_token_reused`, a terminal error.
Serialize sign-out with refresh so a late result cannot restore credentials.
Clear unusable tokens on terminal refresh errors, including `refresh_token_reused`.
Keep credentials through transient failures.

## Antigravity setup

`antigravity.status`, `antigravity.install` and `antigravity.signIn` take empty `params`
and return `{ installed: false } | { installed: true; version: string; signedIn: boolean }`.
`antigravity.models` takes empty `params` and returns `{ models: string[] }`, the ids `agy models` lists.
`antigravity.usage` takes empty `params` and returns what is left of each limit that Gemini models share, from
`agy usage --json`, which uses none of it. An older helper does not have it.

```ts
type Usage = { limits: { window: '5h' | 'weekly'; remaining: number; resetsAt?: string }[] };
```

No path, address, command or account detail crosses the bridge. See the
[proof of concept](antigravity-poc.md).

## Antigravity tasks

`antigravity.run` starts one task and stays open until the client cancels it or closes the port.

```ts
type AgentTask = {
  model: string;
  instructions: string;
  tools: { name: string; description: string; parameters: Record<string, unknown> }[];
};
// Client to helper, during the request.
type AgentInputFrame = { type: 'agent-input'; requestId: string; input: AgentInput };
type AgentInput =
  | { type: 'prompt'; parts: ({ text: string } | { image: Image })[] }
  | { type: 'result'; callId: string; text: string; isError: boolean; image?: Image }
  | { type: 'interrupt' };
type Image = { mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string };
// Helper to client: one JSON object a line, on the `agent` channel.
type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking' }
  | { type: 'call'; callId: string; name: string; input: Record<string, unknown> }
  | { type: 'context'; used: number; window: number }
  | { type: 'turn'; end: 'complete' | 'interrupted' | 'cut' | 'refused' | 'limit' | 'failed'; usage?: Usage };
type Usage = { input: number; output: number; cacheRead: number; reasoning: number };
```

- A `prompt` starts a turn, and the next one waits for its `turn`. `interrupt` ends the turn and keeps
  the conversation. Text from `agy` about its own failures becomes `limit` or `failed`, never `text`.
- `context` is `agy`'s own count, in tokens, of the conversation after a step, and the model's window.
- Every `call` gets one `result`. The client's idle deadline runs only while no call is open, because a
  call can wait for the user. The helper ends a task after 12 hours.
- `forbidden` means that `agy` used something other than the task's tools. `auth_required` means that it
  is not signed in. The helper stops `agy` and deletes the task's folder before it answers.

## Data operations

Only the helper constructs the HTTP method, destination, headers and bearer credential.
Reject redirects. Do not forward SDK headers or accept an endpoint, API key, proxy,
file path or arbitrary fetch options. The helper's internal OAuth traffic is separate
from these [two supported API calls](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference).

| Method | Fixed destination | Success |
| --- | --- | --- |
| `models.list` | `GET https://api.openai.com/v1/models` | Keep only `visibility === "list"` in server order. Show `display_name`, send `slug`. `context_window` and `efforts` are the plan's own limits, which can be below the API's. Invalidate on account change. |
| `responses.stream` | `POST https://api.openai.com/v1/responses` | Only SSE chunks followed by `stream-end` after a validated `response.completed`. |

The extension projects the SDK body onto `Turn`. Convert trusted system instructions
to `instructions` or developer messages. Keep page and tool data at their original
privilege. Send nonempty, ordered history, including previous calls and their outputs
by `call_id`. Images are inline image data URLs for compatible models only. The helper
validates the projection independently, treats function parameter schemas as bounded
JSON data and never dereferences URLs or executes a tool. Reject unknown fields or
unsupported tool types. Use only the exact selected slug for that account.

Rebuild the upstream request with `store: false` and `stream: true`. The allowlist
excludes `previous_response_id`, `max_output_tokens`, sampling overrides and all
other [unsupported fields](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).
The bridge carries flat function definitions. Stage B must verify how the helper maps
them to namespaces or `additional_tools` and back to original function names.
Do not assume the ordinary API-key tool layout works on this route.

## Errors and completion

Return only a stable failure code and optional sanitized HTTP status, upstream code
and request ID. Never include raw upstream bodies or stack traces. Use the
[run contract](run-contract.md#stop-and-resume) and
[OpenAI recovery guidance](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery).

- HTTP 429 and SSE `response.failed` terminate with `billing_stop`. Classify by
  status or parsed event, never by matching display text. The helper must recognize
  failure before forwarding that event. Send the typed error in its place. The
  client maps the request ID back to the run ID for `BillingStop`.
- HTTP 403 maps to `forbidden`. HTTP 401 blocks inference with `auth_required`.
  A missing grant maps to `grant_missing`. Never reconnect OAuth automatically.
- HTTP 503 permits at most two helper retries with backoff before any stream opens,
  then `unavailable`. No retries after stream start. Other upstream failures
  return `upstream_error`.
- Parse SSE across arbitrary read boundaries. A clean HTTP EOF, `[DONE]`, text or a
  tool delta alone cannot finish the turn. Without `response.completed`, return
  `incomplete_stream` unless a more specific error already ended it. The client
  requires both completion and a valid terminal frame before releasing tool calls.

Stage B tests should split a multibyte event across reads, exceed 768 KiB after
JSON escaping, interleave two IDs, cancel one, disconnect during OAuth and inject
a late failure after a tool delta. Reject a mismatched protocol, stale account,
unexpected method, injected HTTP header, oversized frame or out-of-order chunk
before acting on that input.
