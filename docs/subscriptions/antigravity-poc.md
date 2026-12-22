# Antigravity proof of concept · Can the host install `agy` and sign it in?

**Yes, on Apple silicon macOS** · 2026-12-22, `agy` 1.6.2, macOS 27.0.1.

This part covers setup. [The second part](#can-agy-acp-be-limited-to-our-browser-tools) tests
`agy acp` with a fake browser. No task runs on it in the product, see
[ADR 0001](adr-0001-local-host.md#alternatives-on-hold).

## How it works

The package installs the TabSprite host, as before. The user then clicks a button in
**Settings → Antigravity**, and the host does the work as a child process of Chrome.
No Terminal, password or shell profile change is needed.

| Step | What the host does |
| --- | --- |
| Find | Looks in `~/.local/bin`, the Antigravity app's `~/.gemini/bin` and Homebrew's folders. Uses only a binary that meets Google's designated code requirement (team `EQHXZ8M8AV`). |
| Install | Reads the release manifest that Google's own `install.sh` reads, downloads the archive, checks its SHA-512 and then Google's signature, clears the quarantine mark and links the binary into `~/.local/bin/agy`. It never replaces an existing file. |
| Sign in | Runs `agy login`. `agy` opens the default browser and receives the callback on its own loopback port. The host waits for the exit code, up to three minutes. |
| Status | Runs `agy --version` and `agy login --status`, and uses the exit code only. |

`agy` keeps its credentials. The host discards its output, which contains the sign-in
address and the account's email, and passes no API keys from the environment to it.

The package neither contains nor installs `agy`: Google's
[terms](https://antigravity.google/terms) allow running the unmodified program and say
nothing about redistributing it, and the user should choose the download.

## Evidence

Run in Chrome for Testing with a temporary profile and home folder, the built host and the
real download. The macOS `open` command was replaced by a recorder.

| Check | Result |
| --- | --- |
| Install from the settings page | 10 seconds, version 1.6.2, only `agy` left in `~/.local/bin` |
| `agy login` without a terminal | Asked to open `accounts.google.com`, listened on a loopback port |
| Declined consent on the callback | Reported as an unfinished sign-in, no process left |
| Cancel, or leaving the settings page | `agy` stopped, no process left |
| A Mac where `agy` was already signed in | Found the Antigravity app's copy, reported signed in |
| The local, unsigned package in regular Chrome, on that Mac | Host updated in place, settings page showed 1.6.2 and signed in |

## Not shown yet

- A completed Google consent started from Settings. It needs a person and an account.
- A signed, notarized package, and the download in regular Chrome.
- `agy` updates itself. The host does not manage its version.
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
2. Quota errors can only be recognized by their text, which can change. A turn without a
   tool call that ends in a `⚠` message has to count as stopped, never as done.
3. `agy` updates itself, so its tool set can change. Keep all layers: the custom agent, the
   deny rules, and a host that rejects and cancels at any tool call that is not ours.
4. The run folder holds page text in plain files, readable by other users of the Mac unless
   its parent is owner-only. Create it as `0700` and delete it after the run.
5. Tools have to be declared in `mcp_config.json` to load eagerly, so the relay must not
   need a secret there. A Unix socket in the owner-only run folder would do.

### Still open

- Pages with images, long tasks, and pages that try to instruct the agent.
- The relay from MCP to the extension, and approvals through `PromptBroker`.
- Whether AI credits stay off when the plan's own Gemini quota runs out.
