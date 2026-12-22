# Antigravity proof of concept · Can the host install `agy` and sign it in?

**Yes, on Apple silicon macOS** · 2026-12-22, `agy` 1.6.2, macOS 27.0.1.

This covers setup only. Running tasks through `agy acp` stays on hold, see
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
- Everything about tasks: tool isolation, approvals, cancellation and quota errors, as
  listed in the ADR.
