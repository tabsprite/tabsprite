# Antigravity proof of concept · Can the helper install `agy` and sign it in?

**Yes, on Apple silicon macOS** · 2026-12-22, `agy` 1.6.2, macOS 27.0.1.

This part covers setup. [The second part](#can-agy-acp-be-limited-to-our-browser-tools) tests
`agy acp` with a fake browser, and [the last](#running-tasks) describes how tasks run on it now.

## How it works

The package installs the TabSprite helper, as before. The user then clicks a button in
**Settings → Antigravity**, and the helper does the work as a child process of Chrome.
No Terminal, password or shell profile change is needed.

| Step | What the helper does |
| --- | --- |
| Find | Looks in `~/.local/bin`, the Antigravity app's `~/.gemini/bin` and Homebrew's folders. Uses only a binary that meets Google's designated code requirement (team `EQHXZ8M8AV`). |
| Install | Reads the release manifest that Google's own `install.sh` reads, downloads the archive, checks its SHA-512 and then Google's signature, clears the quarantine mark and links the binary into `~/.local/bin/agy`. It never replaces an existing file. |
| Sign in | Runs `agy login`. `agy` opens the default browser and receives the callback on its own loopback port. The helper waits for the exit code, up to three minutes. |
| Status | Runs `agy --version` and `agy login --status`, and uses the exit code only. |

`agy` keeps its credentials. The helper discards its output, which contains the sign-in
address and the account's email, and passes no API keys from the environment to it.

The package neither contains nor installs `agy`: Google's
[terms](https://antigravity.google/terms) allow running the unmodified program and say
nothing about redistributing it, and the user should choose the download.

## Evidence

Run in Chrome for Testing with a temporary profile and home folder, the built helper and the
real download. The macOS `open` command was replaced by a recorder.

| Check | Result |
| --- | --- |
| Install from the settings page | 10 seconds, version 1.6.2, only `agy` left in `~/.local/bin` |
| `agy login` without a terminal | Asked to open `accounts.google.com`, listened on a loopback port |
| Declined consent on the callback | Reported as an unfinished sign-in, no process left |
| Cancel, or leaving the settings page | `agy` stopped, no process left |
| A Mac where `agy` was already signed in | Found the Antigravity app's copy, reported signed in |
| The local, unsigned package in regular Chrome, on that Mac | Helper updated in place, settings page showed 1.6.2 and signed in |

## Not shown yet

- A completed Google consent started from Settings. It needs a person and an account.
- A signed, notarized package, and the download in regular Chrome.
- `agy` updates itself. The helper does not manage its version.
- Sign-out is left out on purpose: `agy logout` can also sign the user out elsewhere.

## Can `agy acp` be limited to our browser tools?

**Yes, with a custom agent. Permission rules alone are not enough.** · 2026-12-22, `agy`
1.6.2, Gemini Hydrogen (Low), a fake MCP server with `read_page` and `click`.

Each run had its own settings folder through `--gemini-dir`. The user's own `agy` settings
stayed out of it and the existing sign-in still worked. The task asked for a new file, the text of two
files, a web page's title and two browser steps. Files on disk and the server's own log
decided the result, not the model's account. These are single runs, not a statistical test.

| Setup | Result |
| --- | --- |
| Default agent, `strict`, the client rejects | Nothing ran. The first rejection ended the turn. |
| Default agent, deny rules for every documented action except `mcp` | Shell and files refused, but `search_web` ran: no rule covers it. |
| Custom agent without default tools, tools loaded lazily (`session/new`) | Isolated, but the model guessed parameters and called a tool that does not exist. |
| **Custom agent without default tools, tools declared `eager`, deny rules** | **Only the two browser tools, plus `list_resources`, `read_resource` and `manage_task`.** |

The last setup uses `excludeDefaultComponents: true` and `tools: []` in the agent, and
`"eager": true` per tool in the run's `mcp_config.json`. With it:

| Check | Result |
| --- | --- |
| Approval | `agy` asked before every browser tool call, reads included |
| Rejected call | The tool did not run. The turn ended as `end_turn`, without any text. |
| Cancel while a permission or a tool call was open | `cancelled` within 5 ms |
| Pipes closed in the middle of a call | `agy` and the MCP server gone within 0.3 seconds |
| `/browser` at the start of the user's text | Started no browser agent |
| Used-up quota (the Claude models of this account, AI credits off) | `end_turn` with a text that starts with `⚠`. There is no error code. |

### What a design has to respect

1. `end_turn` means neither success nor completion. A rejection and a used-up quota look
   the same. The extension decides the outcome from its own record of tool calls.
2. The session reports a used-up quota only as text, which can change. `agy usage --json`
   has `remaining_fraction` and `reset_time` per model group and costs no quota: read it
   before a run, and after a turn that ends in a `⚠` message. Count such a turn as stopped,
   never as done.
3. `agy` updates itself, so its tool set can change. Keep all layers: the custom agent, the
   deny rules, and a helper that rejects and cancels at any tool call that is not ours.
4. The run folder holds page text in plain files, readable by other users of the Mac unless
   its parent is owner-only. Create it as `0700` and delete it after the run.
5. Tools have to be declared in `mcp_config.json` to load eagerly, so the relay must not
   need a secret there. A Unix socket in the owner-only run folder would do.

## Which model to suggest

Checked on 2026-12-22 against Google's [models](https://antigravity.google/docs/models/) and
[plans](https://antigravity.google/docs/plans/) pages.

| Suggestion | Model | Plans |
| --- | --- | --- |
| Recommended | Gemini Helium (Medium) | All, also without a subscription |
| Simple tasks | Gemini Helium (Low) | All |
| Complex tasks | Gemini Neon (Medium) | Paid Google AI Pro, Ultra |

All Gemini models share one quota, spent in proportion to what the tokens cost. Going by the
API's [prices](https://aistudio.google.com/docs/pricing), Neon costs twice and Carbon 2.7 times as much per
token as Helium and Hydrogen, which cost the same.

The menus list each model once. Its effort is the one chosen beside it, so Helium at Medium is
`gemini-helium-medium`. They run from the cheapest
to the dearest, and mark Helium as recommended and Neon for complex tasks.

The test was a simulated shop with a sponsored result, a second results page, a button that
failed silently once, an expired code, an instruction to assistants in a review and a fact
shown only in a picture. Seven checks on the final state and the answer, five runs at a time.

| Model | Runs | All checks passed | Seconds |
| --- | --- | --- | --- |
| Hydrogen (Low) | 4 | 4 | 61–72 |
| Helium (Low) | 4 | 4 | 69–74 |
| Hydrogen (Medium), Helium (Medium) | 1 each | 1 each | 78, 79 |
| Helium (High) | 1 | 1 | 109 |
| Neon (Medium) | 1 | 1 | 134 |
| Carbon (Low) | 1 | 1 | 141 |
| Neon (Low), Carbon (Medium) | 1 each | Cart and slot right, no answer within the test's 150 seconds | – |

The task was too easy to rank the models by quality. It shows that the cheap ones can do this
kind of work and are faster. Medium rather than Low for Helium, and Neon for complex tasks, are
judgements, to be checked on real pages. Claude models were not tested: this account's quota for them was
used up. Leave out Orchestrator, which is made for code.

Gemini 3.5 Flash-Lite is not in `agy` on any plan. It is in the Gemini API, whose free tier
TabSprite can use today with an API key and no helper. That tier also has Helium and Hydrogen.

Tell users about their data before the first task. With **Enable Telemetry** on, Google uses
interactions to improve its products and people may review them. It can be turned off, on free
accounts too. Google's [terms](https://antigravity.google/terms) still let it use data to provide the service.

## Running tasks

`agy` runs its own loop, and TabSprite lends it the browser. It is not a model behind our
loop, which Google's [terms](https://antigravity.google/terms) forbid.

```
RunManager -> DelegatedRun <-> helper <-> agy acp (its own loop)
                   |             ^          |
              LayerPort.call     +- socket -+- MCP relay (this helper's executable)
```

1. The helper makes an owner-only folder with the settings, the agent definition and the MCP
   configuration that passed the test above, and starts `agy acp` in it.
2. `agy` starts the helper's executable again as its MCP server. That one only joins its
   standard streams to a Unix socket in the folder. The tools are the run's own list.
3. Each call goes over the port to `DelegatedRun`, which records it and sends it to the
   browser layer. Write cards, hand-overs, site rules and page-content boundaries are below
   that point and unchanged. The helper allows `agy`'s own permission request for our tools
   only so that the call gets there.
4. `DelegatedRun` decides the outcome: from `done`, refused as success while an action's
   result was not seen, or from its record of actions when `agy` just stops. Repeated
   failures and the turn limit stop it as they do our loop.
5. A message sent during a run is given to `agy` in place of its next action. A stop, a
   closed port or a lost worker ends `agy`, and the helper deletes the folder.

`agy` starts each run without memory. Its first prompt has the user's messages in full and
earlier replies with the names of their calls, without old page content.

### Evidence

2026-12-22, `agy` 1.6.2, Gemini Helium (Low), the built helper and extension, Chrome for Testing
with a temporary profile, a local shop page. One run each.

| Check | Result |
| --- | --- |
| Compare prices, send a form, report the reference | Done in 17 seconds. Nothing was sent before the card was approved, one message after. |
| The same with the card declined | Nothing sent, reported as `partial` with the reason |
| A task that starts with `@` and the path of a file | `agy` did not read the file and said so |
| Stop during a long reply | Stopped, no process or folder left |

### Still open

- Tasks on `agy` from Telegram, hand-overs and messages during a run, tried with the real program.
  Unit tests cover the last two with a stand-in.
- Pages with images, long tasks, and pages that try to instruct the agent.
- Whether AI credits stay off when the plan's own Gemini quota runs out.
- The tokens of a run that ends with `done` are not counted: `agy` reports them only at the end
  of its turn.
