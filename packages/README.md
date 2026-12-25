# ChatGPT plan helper for macOS

This experiment runs browser and Telegram tasks on your ChatGPT plan, on Apple
Silicon macOS. Set it up under **Settings → ChatGPT plan**, then choose a model
in the side panel or with `/model` on Telegram.

See the [privacy disclosure](../extension/PRIVACY.md#experimental-chatgpt-plan-connection).

## Build locally

Use Node 24.22.1 or later, pnpm 10.34.7 and macOS `codesign`, on Apple Silicon.
Run the commands from the repository root.

The helper embeds the official Node 26.15.1 binary, which the build downloads from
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

The build creates a [Node single executable](https://nodejs.org/download/release/v26.15.1/docs/api/single-executable-applications.html)
at `packages/dist/tabsprite-helper`, signed ad hoc with the hardened runtime. The
same file contains the native messaging host and its [installer](../installers/macos/).
Building leaves Chrome untouched.

`pnpm --dir packages run pkg` then makes `packages/dist/TabSprite-Helper-macOS.pkg`,
the package people download. It installs for the current user without a password
and registers the Chrome Web Store version of TabSprite. Without signing
credentials it opens only on the Mac that built it. The release workflow signs
and [notarizes](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)
it, see [Releases](../AGENTS.md#releases).

The tests use simulated OpenAI responses, a real temporary loopback listener,
temporary account files and two independent processes for refresh. The executable
test runs when the binary exists. These checks require no Chrome registration,
account or API key.

## Install

Open the package from the [latest release](https://github.com/tabsprite/tabsprite/releases/latest).
That is all the Chrome Web Store version needs.

A copy loaded unpacked has an ID of its own, which has to be added once.
**Settings → ChatGPT plan** shows the command with the ID filled in. To install
a local build for it, without the package, run as your usual macOS user without
`sudo`:

```sh
EXTENSION_ID='replace-with-the-id-shown-by-chrome'
packages/dist/tabsprite-helper --install "$EXTENSION_ID"
packages/dist/tabsprite-helper --check "$EXTENSION_ID"
```

Without an ID, each command means the Chrome Web Store version.

The installer copies the executable and its caller restrictions to
`~/Library/Application Support/TabSprite/Helper/`. It registers the absolute
executable path with [Google Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
at `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.tabsprite.chatgpt.json`.
This registration applies across Chrome profiles for this macOS user, while each
profile signs in to its own ChatGPT and Google account. Only the
extension IDs added this way are allowed. The project directory can move independently
of the installed helper. Moving an unpacked extension can change its ID.

`--check` verifies both manifests, file permissions and the executable signature
without opening Chrome, reading credentials or making network requests. The local
signature check does not establish the publisher's identity. Use a trusted build.

## Update

Open the newer package, or repeat the install command with a newer build. The
installer verifies the new executable before replacing the old one with a single
rename. The registered IDs, Chrome profiles and account files stay in place. A
missing Chrome manifest is recreated. Use **Refresh status** in settings to see
the helper version from the new connection. A protocol or capability mismatch blocks
the operation until the extension and helper are compatible.

The extension cannot install, update or uninstall the helper through the messaging
protocol.

## Connect in Chrome

1. In TabSprite, open **Settings → ChatGPT plan → Connect TabSprite Helper**. Chrome
   may ask for the optional native messaging permission. Declining leaves the
   regular features available.
2. Choose **Continue with ChatGPT** to [sign in and authorize TabSprite](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).
   Return to settings after the local callback. The helper must receive the
   direct inference grant before it can list models or send a test.
3. Review your usage and credit settings in ChatGPT. Choose an image-capable
   model. **Test** beside it can use plan allowance or credits. It runs up to two
   [inference turns](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference).
   The first asks the model to report the color of a synthetic red square via
   a function call. The second replays the call with a random receipt and
   checks that the model returns the receipt. No real browser tool runs.
4. Choose one of the listed models in the side panel's model menu, or with
   `/model` on Telegram. Terra is suggested for most tasks, Sol for complex
   ones and Luna for simple ones. When ChatGPT refuses a request, for example
   at a usage limit, the task stops. TabSprite never changes to another model.

## Google account through Antigravity (experimental)

**Settings → Google account** lets the helper install Google's `agy` in `~/.local/bin`
and start its Google sign-in. The account's Gemini models are then added
to the model menu and to `/model` on Telegram. **Test** checks a model the same way as
for ChatGPT, as one small task on `agy`, which uses a little of the quota. Gemini Helium at Medium effort is
suggested for most tasks and Neon for complex ones. The task stops at a used-up quota,
and TabSprite never changes to another model. Removing the helper leaves `agy` and its
sign-ins in place.

Each Chrome profile has its own sign-in, apart from the one `agy` has in Terminal. The
helper gives `agy` a home folder per profile, under
`~/Library/Application Support/TabSprite/Antigravity/`, and sets
`AGY_CLI_FORCE_FILE_TOKEN_STORAGE`, because macOS finds no keychain from there. `agy`
does not document this variable: check it again on a new version. The sign-in page opens
in the profile's own Chrome: the helper passes on the address `agy login` prints, and
puts an `open` that does nothing before the real one in `PATH`. For a task the helper
links the profile's sign-in into the task's folder, and never reads it.

## Removal

1. Choose **Sign out** in the ChatGPT plan section while the helper is still
   registered. If revocation cannot be confirmed, review and revoke access in
   ChatGPT. Local sign-out deletes the session and retains the registration.
2. In Terminal, run
   `"$HOME/Library/Application Support/TabSprite/Helper/tabsprite-helper" --uninstall`,
   followed by the extension ID for an unpacked copy. With the last ID, this
   removes the Chrome registration, the executable and the files beside it. It
   leaves account files intact and does not revoke a session.
3. Remove the extension from Chrome. This clears its account reference,
   first-use notice flag and optional permission.
4. To discard the local registration as well, remove the TabSprite
   `~/Library/Application Support/TabSprite/ChatGPT/` directory after all
   profiles have stopped using it. It stores the host ID, issued client ID,
   verified subject and account reference. While signed in, `accounts.json`
   also holds the account's email address, and access and refresh tokens in plaintext. The directory is
   owner-only (`0700`) and the account file is `0600`. The SQLite file
   coordinates processes. The `Antigravity/` folder beside it holds the Google
   sign-ins of the profiles, also in plaintext: choose **Sign out** in the Google
   account section of each profile first. Never share the directory or include it in reports.
