# Run contract for subscription models

[ADR 0001](adr-0001-helper.md) keeps model selection in the extension. This contract
defines the snapshot for one run. Only the ChatGPT route uses [bridge v1](bridge-v1.md).

## As implemented

The first version keeps this contract's guarantees with the extension's own types,
to leave the upstream run manager and agent loop almost untouched:

- The plan is one provider with the fixed id `chatgpt`. `usableModel` and the panel's
  picker never replace one of its models, and never pick one nobody chose.
- `resolveModel` binds a run to the account reference registered when it starts.
- A run record keeps `model.provider`. When the browser closed and the live pair is
  gone, `keepPlan` refuses a run on another provider until the user chooses a model.
- Every failure of the plan ends the run as `failed`, with its reason in words, no
  retry and no other model. Queued messages go back to the user, and a deferred
  compaction is dropped. The user goes on with a new message.

`BackendSelection`, the `interrupted` billing stop and its two offers below are the
design for later. They are not in the code.

## BackendSelection

```ts
type BackendSelection = Readonly<{
  providerId: string;
  model: string;
} & (
  | { authMode: 'api_key'; executionMode: 'native_turns'; billingMode: 'metered' }
  | { authMode: 'local'; executionMode: 'native_turns'; billingMode: 'local' }
  | {
      authMode: 'chatgpt_plan';
      executionMode: 'native_turns';
      billingMode: 'plan';
      accountRef: string;
      accountLabel: string;
      subscriptionOnly: true;
    }
  | {
      authMode: 'vendor_managed';
      executionMode: 'delegated_session';
      billingMode: 'plan' | 'unknown';
      accountLabel: string;
    }
)>;

type AuthMode = BackendSelection['authMode'];
type ExecutionMode = BackendSelection['executionMode'];
type BillingMode = BackendSelection['billingMode'];
```

`providerId` and `model` use the existing [ModelRef](../../extension/src/store/types.ts)
fields. Store the configured provider instance ID and exact model slug, never its
display name. All strings are nonempty. The union is closed. Reject additional
fields, including key material, headers, base URLs and raw account profiles.

| Selection | Mapping |
| --- | --- |
| OpenAI API, Anthropic API, Gemini, Bedrock, OpenRouter, generic OpenAI-compatible | `api_key`, `native_turns`, `metered`. Treat possible usage charges conservatively, including free tiers. |
| Ollama, LM Studio, explicitly configured local oMLX | `local`, `native_turns`, `local` |
| ChatGPT plan | `chatgpt_plan`, `native_turns`, `plan`. Require a matching, authorized registration. |
| Antigravity | Reserved only. `vendor_managed`, `delegated_session`, `plan` if credits are known to be off, otherwise `unknown`. Reject delegated execution in v1. |

At the [baseline](baseline.md), [LOCAL_KINDS](../../extension/src/store/settings.ts)
contains only Ollama and LM Studio. [oMLX metadata](../../extension/src/llm/model-info.ts)
can occur on a generic endpoint. A model name, server response or URL alone cannot
establish local billing. Until a local configuration is explicit, keep such endpoints
in the generic row. Only offer a confirmed local backend for a local continuation.

`accountRef` is a helper-generated, opaque identifier bound to one validated registration.
It conveys no authority. A new account or workspace gets a different reference even
when labels match. `accountLabel` is a local display alias, such as “Personal 1”.
Use the reference for equality. Never use email or an OAuth client ID as the
reference. Keep account data out of model input, Telegram messages, exports and logs.

## Selection and lifetime

1. Capture the explicit choice or existing conversation binding at
   [RunManager launch](../../extension/src/extension/run-manager.ts), before asynchronous
   resolution can pick up a settings change. Identify a previous plan choice **before**
   calling [usableModel](../../extension/src/store/settings.ts). Retain the last
   explicit plan binding with the conversation across restarts and provider removal
   until the user changes it. A session-only `LivePair` is insufficient.
2. For a plan, require the chosen provider, exact account reference, grant, advertised
   capabilities and listed, tool-capable model. If any is missing, block the start and
   surface the reason. Never select a default, another account or the first working
   model. Preserve legacy fallback among non-plan providers for existing non-plan users.
   Entering a plan also requires an explicit selection or explicitly configured default.
3. Freeze a copy for `runId` before the first inference or browser tool. Persist the
   selection with the run and emit it with `runId` in the local [Journal](../../extension/src/extension/journal.ts).
   The bounded journal is for replay. The durable record retains the binding when the
   journal expires. Keep the existing analytics summary `RunModel` separate.
4. All turns, retries and compaction use that binding. A picker change applies to a
   later run. If the selected account is signed out, replaced or loses its grant, stop
   affected requests. Refresh may rotate credentials for the same registration only.
   A disconnected run stays interrupted until the user explicitly resumes it.
5. Apply the same rules to panel requests, restored conversations and
   [Telegram model selection](../../extension/src/telegram/model.ts). Remote clients
   cannot authorize a new account or change billing to escape a stop. A stale selection
   requires a new user choice at the computer. Do not change remote `ask` mode.

The plan path bypasses API-key lookup and ignores environment keys. Never fall back
to the SDK's default network transport when the helper is absent. Keep the existing
[1,024-token connection probe](../../extension/src/llm/connection.ts) for legacy providers.
For a plan test, list models and send one short streamed tool probe with no output
limit. A successful list alone does not demonstrate tool support.

## Stop and resume

`subscriptionOnly` defaults to true for ChatGPT. It prevents automatic changes of
billing path. It cannot set or inspect the user's ChatGPT credit preferences. Explain
on first use how to review Settings → Usage. An app limit below 100% blocks credit
use where that control applies. Workspace rules can differ. See
[ChatGPT usage and credits](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites).

```ts
type BillingStop = Readonly<{
  runId: string;
  kind: 'billing_stop';
  cause: 'http_429' | 'response_failed';
}>;
```

Persist `BillingStop` with the current run and `status: 'interrupted'` before
notifying listeners. Keep the cause separate from the display text. The existing
[restart logic](../../extension/src/agent/restore.ts) treats the legacy value
`paused` as a user takeover and converts it to `stopped`. Restore the billing
decision from the record even if the journal has expired.

Check this stop before the normal [end-of-run cleanup](../../extension/src/extension/run-manager.ts)
can send queued messages or start deferred compaction. Return unsent messages to
the user. Neither a new ordinary message nor a generic resume can clear the stop.

| Event | Required outcome |
| --- | --- |
| HTTP 429 or SSE `response.failed` | Raise `BillingStop`, pause immediately and suppress all automatic retries. Preserve the specific cause. A failed stream alone does not prove quota exhaustion. |
| HTTP 403, including `subscription_sharing_user_not_eligible` | Explain the restriction and end this attempt. No retry or OAuth loop. |
| HTTP 503 before the stream | Only the helper may retry with bounded backoff. Preserve credentials. After exhaustion, surface unavailability. |
| Missing grant, account mismatch or terminal refresh failure | Block inference. Offer account recovery on the computer. |
| Cancel, disconnect, invalid stream or EOF without completion | Discard pending tool calls. Never infer success or automatically resubmit the turn. |

A plan adapter must stop [general retry and fallback handling](../../extension/src/llm/stream.ts)
from retrying a terminal outcome. Only a completed response can release its tool
calls. Retain completed tool results, pending verification and guard state on pause.
If a previous write's outcome is uncertain, verify it before any further action.
Replaying history sends recorded results to the model. It never dispatches past calls.

For `BillingStop`, offer **try later** with the same binding or **continue locally**
after explicit selection of a local model. Either starts a new run from the last safe
checkpoint. Never mutate the paused snapshot. Require a separate explicit choice for
any metered future task.

## Stage B checks

- Remove the selected plan with a working metered default and a key in the environment.
  Repeat after a restart, through the panel and through Telegram. Expect zero API calls.
- Change defaults during resolution and switch to an account with the same label
  during a turn. Expect the original binding or a stop, never a silent switch.
- Record one completed submit, queue a message and request compaction. Then return
  429 or stream a second tool call followed by `response.failed`. Restart the worker
  and exercise each resume choice. Assert no automatic inference, one submit in total,
  no execution of partial calls, preserved verification state and no metered request.
- Run the legacy provider suite without the helper or permission. Existing selection,
  probes and local calls must still work.
