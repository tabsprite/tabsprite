# ChatGPT plan development build for macOS

This experiment runs browser and Telegram tasks on your ChatGPT plan, on Apple
Silicon macOS. Set it up under **Settings → ChatGPT plan**, then choose a model
in the side panel or with `/model` on Telegram.

See the [design decision](../docs/subscriptions/adr-0001-local-host.md),
[bridge protocol](../docs/subscriptions/bridge-v1.md) and
[privacy disclosure](../extension/PRIVACY.md#experimental-chatgpt-plan-connection).

## Build locally

Use Node 24.22.1 or later, pnpm 10.34.7 and macOS `codesign`, on Apple Silicon.
Run the commands from the repository root.

The host embeds the official Node 26.15.1 binary, which the build downloads from
nodejs.org once, checks against a pinned SHA-256 and keeps in `packages/.cache/`.
Your own Node only runs the build, so a Homebrew install works.

```sh
pnpm --dir extension install --frozen-lockfile
pnpm --dir extension build
pnpm --dir packages install --frozen-lockfile
pnpm --dir packages run macos
pnpm --dir packages type-check
pnpm --dir packages test
```

The build creates an ad hoc signed [Node single executable](https://nodejs.org/download/release/v26.15.1/docs/api/single-executable-applications.html)
at `packages/dist/tabsprite-host`. The same file contains the local
[installer](../installers/macos/) and the native messaging host. Building leaves
Chrome untouched. This build is for local testing. A public release still needs
[Developer ID signing and notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

The tests use simulated OpenAI responses, a real temporary loopback listener,
temporary account files and two independent processes for refresh. The executable
test runs when the binary exists. These checks require no Chrome registration,
account or API key.

## Install for one extension ID

In a test Chrome profile, go to `chrome://extensions`, enable **Developer mode**
and **Load unpacked** from `extension/dist/`. Open **Settings → ChatGPT plan**
for the install command with this extension's ID already filled in. Alternatively,
copy the ID from Chrome and replace the value below. Run as your usual macOS
user without `sudo`.

```sh
EXTENSION_ID='replace-with-the-id-shown-by-chrome'
packages/dist/tabsprite-host --install "$EXTENSION_ID"
packages/dist/tabsprite-host --check "$EXTENSION_ID"
```

The installer copies the executable and its caller restrictions to
`~/Library/Application Support/TabSprite/NativeHost/`. It registers the absolute
executable path with [Google Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
at `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.tabsprite.chatgpt.json`.
This registration applies across Chrome profiles for this macOS user. Only the
specified extension ID is allowed. The project directory can move independently
of the installed host. Moving an unpacked extension can change its ID.

`--check` verifies both manifests, file permissions and the executable signature
without opening Chrome, reading credentials or making network requests. The local
signature check does not establish the publisher's identity. Use a trusted build.

## Update

Build the updated source and repeat the install command for the same ID.
The installer verifies the new executable before replacing the old one with a
single rename. Existing profiles and account files stay in place. A missing
Chrome manifest is recreated. Use **Refresh status** in settings to see the host
version from the new connection. A protocol or capability mismatch blocks the
operation until the extension and host are compatible.

```sh
pnpm --dir packages install --frozen-lockfile
pnpm --dir packages run macos
packages/dist/tabsprite-host --install "$EXTENSION_ID"
packages/dist/tabsprite-host --check "$EXTENSION_ID"
```

To switch IDs, sign out and uninstall using the old ID first. The extension
cannot install, update or uninstall the host through the messaging protocol.

## Connect in Chrome

1. In TabSprite, open **Settings → ChatGPT plan → Connect local host**. Chrome
   may ask for the optional native messaging permission. Declining leaves the
   regular features available.
2. Choose **Continue with ChatGPT** to [sign in and authorize TabSprite](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).
   Return to settings after the local callback. The host must receive the
   direct inference grant before it can list models or send a test.
3. Review your usage and credit settings in ChatGPT. Choose an image-capable
   model. **Test model** can use plan allowance or credits. It runs up to two
   [inference turns](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference).
   The first asks the model to report the color of a synthetic red square via
   a function call. The second replays the call with a random receipt and
   checks that the model returns the receipt. No real browser tool runs.
4. Choose one of the listed models in the side panel's model menu, or with
   `/model` on Telegram. Terra is suggested for most tasks, Sol for complex
   ones and Luna for simple ones. When ChatGPT refuses a request, for example
   at a usage limit, the task stops. TabSprite never changes to another model.

## Removal

1. Choose **Sign out** in the ChatGPT plan section while the host is still
   registered. If revocation cannot be confirmed, review and revoke access in
   ChatGPT. Local sign-out deletes the session and retains the registration.
2. From the repository root, run
   `packages/dist/tabsprite-host --uninstall "$EXTENSION_ID"` with the same
   ID used to install. If the checkout is gone, use the installed executable
   at `"$HOME/Library/Application Support/TabSprite/NativeHost/tabsprite-host"`
   with the same arguments. This removes the matching Chrome registration,
   executable and adjacent manifest. It leaves account files intact and does
   not revoke a session.
3. Remove the test extension from Chrome. This clears its account reference,
   first-use notice flag and optional permission.
4. To discard the local registration as well, remove the TabSprite
   `~/Library/Application Support/TabSprite/ChatGPT/` directory after all
   profiles have stopped using it. It stores the host ID, issued client ID,
   verified subject and account reference. While signed in, `accounts.json`
   also holds access and refresh tokens in plaintext. The directory is
   owner-only (`0700`) and the account file is `0600`. The SQLite file
   coordinates processes. Never share the directory or include it in reports.

## Verification still needed before beta

- Verify registration, grants, vision, function namespaces and multi-turn
  replay against a real consenting account.
- Exercise the [run contract](../docs/subscriptions/run-contract.md) after
  a browser write, against a real usage limit. Tests cover refusals with a fake
  host.
- Verify a real permission grant, upgrade without disablement and Chrome Web
  Store acceptance separately from the local warning and denial checks.
