# AGENTS.md

Guidance for AI coding assistants and contributors working in this repository. `CLAUDE.md` is a symlink to this file; edit only `AGENTS.md`.

## What TabSprite is

TabSprite is a fork of [Nanobrowser](https://github.com/nanobrowser/nanobrowser) (Apache-2.0), an AI web automation Chrome extension, **plus a Telegram remote control**. An experiment runs tasks on the user's ChatGPT plan through a local macOS helper. The user sends a task from their phone; the agent in their own Chrome does it with their own model; the result goes back to Telegram.

- **Base:** upstream `master` at `09ffdf4` (v0.3.0 rewrite, 2026-12-04). Its default branch is `master`; ours is `main`.

## Layout

- `extension/` - The Nanobrowser fork, imported with `git subtree`: the whole Chrome extension, including our Telegram module
- `packages/` - The experimental ChatGPT plan helper and the protocol it shares with the extension. `packages/README.md` says how to build and install it
- `installers/` - Installs the helper for Chrome, and makes the macOS package people download
- `worker/` - Our Cloudflare Worker for QR pairing. `worker/README.md` says how it works and how to deploy it
- `AGENTS.md` - This file; `CLAUDE.md` links to it
- `assets/` - The sources of the icon and logo; the PNG files in `extension/public/` and the package's `installers/macos/resources/logo.png` are rendered from them, and `telegram-avatar.jpg` there, the picture of bots made with the QR code, from `avatar.png`
- `store/` - The Chrome Web Store listing: texts, permission reasons and images. A change to permissions or to what data leaves the browser updates it
- `.github/` - Our CI and the release workflow. GitHub runs workflows only from the repository root, so upstream's in `extension/.github/` do nothing here
- `README.md`, `LICENSE`, `NOTICE` - The project's own. In `extension/`, `PRIVACY.md` and `SECURITY.md` are ours too; the other documents there are upstream's

**Paths below are relative to `extension/`**, except `worker/` and files named as being at the root.

Upstream's own guide is `extension/AGENTS.md`: its architecture, layer invariants, import rules and toolchain. Read it before changing code in `extension/`, and follow it, but don't edit it. Where the two disagree, this file wins, even though the other one is nearer the code.

One upstream rule is deliberately relaxed: "Nothing outside the extension can drive the layer or the agent." The paired Telegram owner can, only through `src/telegram/` and only under the security rules below. For a task the user started on an Antigravity model, Google's `agy` can call the agent's own tools, only through `src/extension/helper/antigravity-run.ts`, for that one run.

## Scope

- **In scope:** connecting a Telegram bot (QR code, or a token pasted by hand), running tasks from Telegram, progress, confirmations, questions, screenshots on request, and the settings for these.
- **Experimental:** tasks on a ChatGPT plan, macOS on Apple silicon only. Its tokens stay in the helper, never in Chrome. A plan model is never replaced by another model on its own, and a refusal such as a usage limit ends the run without a retry.
- **Experimental:** tasks on the user's Google account through Google's `agy`, on the same helper. `agy` runs its own loop and gets only the tools of the run; every call takes the same path to the browser as our loop's, with the same approvals. Never read its credentials, and never use it as a model behind our own agent loop: Google's terms forbid both. It updates itself, so keep every layer in `packages/helper/antigravity-run.ts` that takes its own tools away (the agent without default tools, the deny rules, and the stop at any other tool), and check them again on a new version. The rules above for a plan's model hold here too.
- **Out of scope, don't add unless asked:** other chat apps, group chats, several users per bot, browsers other than Chrome, desktop or file system control, scheduled tasks, memory, skills, hosted models or cloud browsers, paid features, keeping the computer awake.

## Keep the fork easy to merge

This constraint shapes most decisions here.

- New code goes in `src/telegram/`, `src/options/TelegramSection.tsx` and `worker/`. ChatGPT plan code goes in `src/extension/helper/`, `src/llm/chatgpt.ts`, `src/llm/plan.ts`, `src/ui/chatgpt.ts`, `src/options/ChatGPTSection.tsx`, `packages/` and `installers/`. Antigravity code goes beside it, in files named after it. Both settings pages are `src/options/PlanPage.tsx` with their own sign-in: keep them alike. Free start is `src/options/FreeStart.tsx`: a Google account through `agy` on a Mac with Apple silicon (`GoogleStart.tsx`, `google-start.ts`), a free Gemini key elsewhere (`free-start.ts`). `PlanStart.tsx` beside it leads to the ChatGPT plan.
- Upstream files get small hooks only, a few lines each.
- Don't reformat, rename, move or refactor upstream files, and don't fix unrelated upstream problems along the way.
- Don't change the agent loop, the browser control layer, the permission logic or the prompt cards. If a task seems to need that, stop and ask.
- Bring upstream changes in with `git subtree`, from the repository root, in a commit of their own. Never copy files over by hand, and always add `--squash`: upstream's own commits stay out of this repository's history.

  ```bash
  git subtree pull --prefix=extension --squash https://github.com/nanobrowser/nanobrowser.git master
  ```

- Merge a pull request that contains a subtree pull with a merge commit, not a squash or a rebase.

## Architecture

The Telegram module acts as one more side panel. It passes a virtual `PanelConnection` to `RunManager.handle()`, turns Telegram messages into `PanelCommand`s, and turns the `PanelEvent`s its `sink` receives into Telegram messages.

```
Telegram <-> src/telegram <-> RunManager.handle() / Journal <-> agent <-> browser control layer
```

| Upstream hook | Where | Used for |
| --- | --- | --- |
| Worker wiring | `src/extension/index.ts` | Start the module; listeners are registered synchronously at worker start |
| Commands in | `RunManager.handle()` in `src/extension/run-manager.ts` | `send`, `stop`, `subscribe`, `answer` |
| Screenshots | `RunManager.capture()`, in `src/extension/capture.ts` (ours) | `/shot`. Panels use `screenshot-tab`, which is refused during a run |
| Events out | `Journal.subscribe()` in `src/extension/journal.ts` | `run_status`, `message_end`, `tool_execution_end`, `prompt_open`, `prompt_closed`, `attached` |
| Action check | `confirmGate()` in `src/browser-control/core/interaction/gate.ts`, `judgeAction` of `SessionConfig`, `src/extension/action-judge.ts` (ours) | Keywords only start the check: the run's model says what a step does (pay, grant, delete, submit, nothing), and the user decides what it cannot tell. Only what would stop or ask is judged. Don't answer a false stop with one more list of words or sites. `agy` is never asked |
| Protocol types | `src/ui/protocol.ts` | `PanelCommand`, `PanelEvent`, `OpenPrompt` |
| Settings page | `SECTIONS` in `src/options/App.tsx` | The Telegram section |
| Storage | `createStorage()` in `src/store/storage.ts` | The `na.telegram` key in `chrome.storage.local` |
| ChatGPT and Antigravity worker wiring | `src/extension/index.ts` | Listen for the settings page's requests |
| ChatGPT provider | `createModel()` in `src/llm/providers.ts`, `resolveModel()` in `src/extension/models.ts` | The kind `chatgpt`, whose requests go through the helper |
| ChatGPT model choice | `usableModel()` in `src/store/settings.ts`, `pickModel()` in `src/side-panel/Composer.tsx` | A plan model has no fallback |
| ChatGPT refusals | `#launch()` in `src/extension/run-manager.ts`, `unwrapError()` in `src/llm/errors.ts` | Hand the queue back; keep the reason's text |
| ChatGPT in the menus | `src/side-panel/App.tsx`, `src/side-panel/ModelMenu.tsx`, `src/options/ProvidersSection.tsx` | Suggested models; the plan's row |
| Antigravity runs | `#launch()` and `#compact()` in `src/extension/run-manager.ts`, `resolveModel()` in `src/extension/models.ts` | `DelegatedRun` in place of `AgentLoop`. It extends that class for the first turn, hand-overs, guards and unverified actions: after an upstream merge, check what changed there |
| Usage and context | `SECTIONS` in `src/options/App.tsx`, the `usage` slot of `src/side-panel/Composer.tsx` | `UsageSection`, `UsageMenu`, `src/ui/Quota.tsx`, `src/ui/usage.ts`. The last one reads the text of the notice `compact()` leaves |
| ChatGPT build | `wxt.config.ts`, `tsconfig.json`, `vitest.config.mts` | `../packages` resolves `zod` from the extension |
| ChatGPT permission | `src/ui/manifest-permissions.ts` | `nativeMessaging`, optional |

Files in `src/telegram/`:

- `index.ts` - Wiring in the worker: listeners, the settings page's requests, sending
- `bridge.ts` - Owner check, pairing, commands, tasks and their results, presses on buttons, answers to questions
- `pairing.ts` - The browser's side of QR pairing. A build can name another service with `VITE_PAIRING_URL`, or none with an empty one. Nothing is connected until the user confirms the account
- `poller.ts` - Receiving: alarm, waiting for messages, offset, deduplication
- `bot-api.ts` - API client
- `progress.ts` - The one message that shows a run's steps, edited in place; `/status` uses its text
- `markdown.ts` - The agent's Markdown as plain text and message entities. No parse mode is used, so untrusted text needs no escaping and cannot become markup
- `render.ts` - Events to messages; which cards get buttons, and what each button answers
- `store.ts` - The stored state and the settings page's request types. Only the worker writes it

The virtual connection is not in `RunManager.connections`: those are the open panels, which get selections and handed-back messages. `worker/` hands over the bot token during QR pairing and does nothing else.

**Import rule:** `src/telegram/` uses the public methods of `RunManager` and the protocol types. It never imports `src/agent/` or `src/browser-control/`. `src/options/` still must not import `src/extension/`.

### Service worker rules

- The worker can be killed at any moment. Keep nothing important only in memory.
- Receiving and tasks both run in the worker. A `chrome.alarms` alarm looks for messages every 30 seconds. After a recent message or while a pairing code waits, each look waits up to 25 seconds for one; looks follow each other without a pause only while messages come in or a task runs.
- The offscreen document is upstream's and only makes blob URLs (reason `BLOBS`). Don't use it, or anything else, to keep the worker awake: the Chrome Web Store compares the declared reasons with the code.
- Save the `getUpdates` offset only after the bridge has handled the update. Updates can therefore arrive twice: deduplicate them.
- Telegram errors: on 429 wait for `retry_after`; on 409 (the bot is polled elsewhere) and 401 (bad token) stop polling and tell the user.

## Security rules

Remote control hands every site the user is logged in to over to a chat window. These rules are not open for change without the maintainer's explicit approval.

1. **Owner only.** Handle updates only from the paired owner's user ID, in a private chat. Drop everything else without a reply. Check `callback_query` senders the same way, and that the prompt is still open.
2. **Remote conversations run in `ask` mode.** Telegram offers no way to switch to `auto`; "Allow on this site" is offered only on write cards that allow remembering the site.
3. **Payments, access grants, passwords and other secrets stay at the computer.** For `handover` and `ask-takeover` prompts, Telegram only says to go to the computer. Never add a remote button for them. One exception: when a name only holds words about paying or granting access and neither the rules nor the model can tell what the step does, the user is asked, and may press Continue in Telegram for that one step. A certain payment or access grant (`certain` in `classify.ts`) is never put to the model or to this question, and neither are secret fields.
4. **No bypasses.** Site rules, blocked sites and page-content boundaries apply to remote tasks as they do to local ones.
5. **Tokens never leak.** Bot tokens appear in Bot API URLs, so strip them from every error and log. Never commit a token, and keep the Worker's secrets in `wrangler secret`.
6. **Escape what goes out.** Model and page text is untrusted: escape HTML before sending it to Telegram.
7. **Screenshots are sent only when the user asks**, and with the question whether a step pays for something or grants access, unless the user turned that off in Settings → Telegram. Telegram bot chats are not end-to-end encrypted.
8. **No analytics.** Builds of this fork ship without a PostHog key.

A change to what data leaves the browser, or where it goes, updates `PRIVACY.md` in the same pull request.

## Commands

Run these in `extension/`. Node 24 LTS and the pnpm version pinned in `package.json` (`corepack enable`). Always `pnpm`, never npm or yarn.

```bash
cd extension
pnpm install
pnpm dev          # development build; load extension/dist/ unpacked in chrome://extensions
pnpm build        # production build into extension/dist/
pnpm test         # unit tests (Vitest), in __tests__/ folders
pnpm type-check
pnpm lint         # includes the import rules
pnpm prettier     # formats extension/
```

Before calling a change done, run `pnpm prettier`, `pnpm lint`, `pnpm type-check` and `pnpm test`, and say which ones you ran. For a change in `worker/`, run `pnpm test` there. For a change in `packages/` or `installers/`, run `pnpm type-check` and `pnpm test` in `packages/`; after `pnpm run macos`, the tests cover the executable too. `pnpm autorun <check>` runs the browser checks; use it when a change touches what they cover.

## Releases

The tag decides both the commit and the version. `.github/workflows/release.yml` checks and builds it, and puts the zip in a **draft** GitHub release; the maintainer publishes the draft.

- Versions are TabSprite's own, from `0.1.0`, and say nothing about upstream's. A fix raises the last number; a feature or a larger upstream merge raises the middle one.
- Use numeric tags (`vX.Y.Z`) for both regular releases and test builds. The workflow creates a regular draft by default, including for `0.x`.
- For a regular release, leave **Set as a pre-release** unchecked and select **Set as the latest release** when publishing. For a test build, explicitly mark the draft as a pre-release and keep the previous regular release as Latest.
- Don't change `version` in `extension/package.json`: the workflow sets it from the tag. A local build takes its version from the last tag, and `chrome://extensions` shows what it was made from and when, such as `0.2.2-dev.3 (5442fc6, 12-16 09:32:19)`.
- `WHATS_NEW` in `src/ui/whats-new.ts` is keyed by version and its entries are upstream's. Before releasing a version it has an entry for, replace or remove that entry.
- The workflow also attaches the ChatGPT plan's helper, `TabSprite-Helper-macOS.pkg`. Settings links to that name in the latest release, so every release needs it. While the helper's version is that of the last release, the workflow takes the package from there. It builds, signs and notarizes a new version, and fails without these repository secrets: `MACOS_CERTIFICATES` (a base64 `.p12` with the **Developer ID Application** and **Developer ID Installer** certificates and their keys), `MACOS_CERTIFICATES_PASSWORD`, `MACOS_NOTARY_KEY` (the text of an App Store Connect API key's `.p8`), `MACOS_NOTARY_KEY_ID` and `MACOS_NOTARY_ISSUER`.
- Raise the last number of `version` in `packages/package.json` when the helper changes: Settings and the installer show it, and a release fails when only the code changed. Raise it for a security update of Node too, which the package contains. `0.1.0` is the first released helper, in TabSprite 0.3.0.
- Never move or reuse a tag. If a draft is bad, delete it, fix the problem and tag the next version.

To release:

1. Pick a commit on `main` where CI passed, and the last **Helper** run too (it runs only when the helper changes), build it, load it in Chrome, and run a task that needs a confirmation.
2. Tag it and push the tag:

   ```bash
   git tag -a v0.1.0 -m "TabSprite 0.1.0"
   git push origin v0.1.0
   ```

3. When the workflow is done, install the zip and the package from the draft release, edit the notes, check the release flags and publish.
4. Once the Chrome Web Store update is live, verify the install link in `README.md` and update any version or visibility notes there.

## Working rules

- One change per branch and pull request, with a diff limited to it.
- Ask before adding a dependency or a manifest permission. The manifest already has what Telegram needs.
- Unit test the pure parts of `src/telegram/` (parsing, owner check, deduplication, rendering, splitting long messages) with a fake Bot API. Tests never call the real Telegram API or need a real token.
- User-facing text goes through the catalogues in `src/ui/locales/`, under `telegram.*`, `chatgpt.*` or `antigravity.*`, in all three: `en`, `zh_CN`, `zh_TW`.
- Check Bot API behaviour against the [official documentation](https://core.telegram.org/bots/api) rather than memory, managed bots above all: they are new.
- Code, comments, commits and docs are in English. Commit messages use the present tense ("Add feature").
- Don't add AI attribution to commits or pull requests: no `Co-Authored-By` lines for an assistant, no "Generated with" lines.

## Licence and naming

- The product is **TabSprite** in everything users or the model see; `src/ui/__tests__/branding.test.ts` checks the catalogues and page titles. After merging upstream, look for its name, logo and links in what came in.
- The program in `packages/` is **TabSprite Helper** (TabSprite 助手) to users, in its package too. What is installed on a Mac has that name as well, and code calls it the helper. "Host" there means something else: a web host, Chrome's `NativeMessagingHosts` folder, or the host ID OpenAI asks for.
- Internal names stay upstream's: the `nanobrowser` database, the `nb.` storage keys, the `[Nanobrowser note:` label (a security boundary) and the `metadata.nanobrowser` fields of shortcuts. Renaming them would break stored data or make merges harder.
- Nothing may point users to Nanobrowser's services as if they were ours. The rating card (`RATING_ENABLED` in `src/store/rating.ts`) and the uninstall page are off until TabSprite has its own.
- Apache-2.0 grants no trademark rights, so don't use the Nanobrowser name or logo as ours; "based on Nanobrowser" is fine.
- Keep upstream's `LICENSE` in `extension/` and its copyright notices, and keep the statement in `NOTICE` that `extension/` is modified (Apache-2.0, section 4). Update its commit after merging upstream.
- Code taken from another project needs a compatible licence, and its copyright and licence text in `THIRD_PARTY_NOTICES` at the root. That includes [ChromeClaw](https://github.com/algopian/chromeclaw) (MIT), the reference for Telegram polling.
