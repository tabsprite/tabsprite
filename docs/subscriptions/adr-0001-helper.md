# ADR 0001 · Keep browser control in the extension and ChatGPT credentials on the device

**Accepted for the macOS proof of concept** · Decision of 2026-12-19, recorded 2026-12-21.

Stage A specifies the design. It ships no provider, helper, permission or change to data flow.
See the [build and test baseline](baseline.md), [run contract](run-contract.md) and
[native messaging protocol v1](bridge-v1.md).

## Context

TabSprite should let a user who already has access to ChatGPT plan usage opt in without
changing how API keys or local models work. A browser extension alone cannot provide the
credential storage required by [OpenAI's account and session guidance](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions).
A hosted relay would take custody of users' credentials and page content and change the
[open-source, locally hosted deployment model](https://developers.openai.com/siwc/token-sharing-open-source).
Running another agent would duplicate the extension's tool and approval logic.

## Decision

Keep the existing agent in Chrome. Add an optional local process for Sign in with ChatGPT
and two authenticated API operations. Start with Apple Silicon macOS, package Node 24 as a
single executable, and share TypeScript and Zod definitions between both ends. Port to
Windows and Linux only after the macOS beta.

| Boundary | Responsibility |
| --- | --- |
| Extension | `RunManager` fixes the backend. The existing agent plans and uses tools. Browser control enforces site rules and page-content boundaries. `PromptBroker` remains the only approval point. |
| Extension service worker | `src/extension/helper/` owns the port, validates callers and injects a transport through the model factory's `fetch` interface. Keep Chrome APIs out of `src/llm/` and worker imports out of options. |
| Helper | `packages/helper/` holds credentials, handles a temporary OAuth callback and sends restricted requests to OpenAI. It has no browser tools, shell interface, generic proxy, public listener or authority to approve actions. |
| Shared contract | `packages/bridge-protocol/` will validate v1 at both ends. The installer registers an absolute executable path and exact allowed extension origins. Helper and extension can update independently. |

The user opts in from settings on the computer. Only then may the extension request
`nativeMessaging` and connect. Close idle ports. A missing or incompatible helper blocks
only the selected plan route. API keys, local models, voice input, existing storage keys
and the Cloudflare pairing Worker retain their current paths.

Do not hard-code a paid-plan list for this open-source integration. The
[current availability guidance](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)
distinguishes commercial apps from supported open-source tools. Verify eligibility
during the proof of concept. A successful login alone cannot authorize inference.

Telegram remains an owner-only private chat in `ask` mode. A remote run uses the same
frozen selection and billing stops. Keep sign-in, account changes, credit settings,
payment, secrets and handovers at the computer. No subscription credentials, account
labels, login links or helper diagnostics go to Telegram.

## Alternatives on hold

**Antigravity and BrowserToolGateway (Stage D).** [Google's additional terms, section 6](https://antigravity.google/terms/)
allow using the unmodified runtime through supported interfaces such as ACP. They prohibit
extracting credentials for external use, bypassing the runtime, turning it into a raw
model backend for another loop, and sharing or reselling individual entitlements.
Any future integration must delegate the session to the user's own `agy`. Never present
it as inference for TabSprite's agent. Reconsider only with a separate design for a
run-scoped tool gateway, enforced tool isolation, approval, cancellation and verification
of outcomes. A successful process exit cannot clear outstanding verification work.
Update of 2026-12-22: a [proof of concept](antigravity-poc.md) lets the helper install `agy`
and start its sign-in. Later that day tasks followed, with
[the separate design](antigravity-poc.md#running-tasks) this section asks for. The tool
gateway is the extension's existing browser layer, reached by a run-scoped relay.

**Claude subscriptions (Stage E).** [Anthropic's Agent SDK guidance](https://code.claude.com/docs/en/agent-sdk/overview#get-started)
requires prior approval to offer claude.ai sign-in or subscription limits through a
third-party product. Defer implementation and advertising pending written approval.
Invoking a locally installed CLI does not resolve that product constraint. Keep the
Anthropic API-key provider. Reassess the approved scope and gateway requirements before
starting any delegated integration.

## Consequences and evidence still needed

The helper adds installation, signing, notarization, updates and process startup costs.
Keep it optional. Revisit the runtime choice if measured size or latency is unacceptable.
Review the preview documentation again before implementation. A paid product or remote
service requires a new decision and a review of OpenAI's onboarding requirements.

Stage B must demonstrate all six items before treating the plan route as viable.

1. Register TabSprite, validate the issued client and identity, and verify the direct grant.
2. Exercise SDK function definitions, tool calls, results and stateless multi-turn replay.
3. Send an image to a compatible model.
4. Simulate HTTP 429 and a failed stream after a browser write. Observe one write, a pause and zero metered requests.
5. Race two helper processes against one rotating session without reusing a refresh token.
6. Verify optional permission acquisition, the upgrade path without disablement and Chrome Web Store acceptance. Record store evidence separately from local checks.

Stage C covers installation and updates, settings, billing safeguards, provider and Telegram
regressions, and store publication. Obtain approval before adding dependencies or manifest
permissions. Update privacy disclosures and the store listing with changes to data flow
or permissions. Any change to the agent loop, browser controls, permissions logic or
prompt cards needs separate maintainer review before implementation.
