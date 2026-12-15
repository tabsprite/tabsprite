# TabSprite

TabSprite is an open-source Chrome extension with an AI agent that works in your own browser, on the sites you are already logged in to. It is being built so that you can send it tasks from your phone, over Telegram, and get the results back there.

You bring your own model: a cloud provider with your API key, or a local server such as Ollama or LM Studio.

> [!IMPORTANT]
> **Early development.** The browser agent works from the side panel. **The Telegram remote control is not built yet**, and there is no release in the Chrome Web Store.

## Status

| Part | State |
| --- | --- |
| Browser agent, side panel, model providers | Works; inherited from Nanobrowser |
| Connecting a Telegram bot, by QR code or with your own bot token | Planned |
| Tasks, progress and results over Telegram | Planned |
| Approving or declining changes from Telegram | Planned |

## Install

You need Chrome 125 or later on a computer.

1. Open [Releases](https://github.com/tabsprite/tabsprite/releases) and download `tabsprite-<version>.zip` from the newest one. The "Source code" files there cannot be installed as they are. If no release is listed yet, [build it from source](#build-from-source).
2. Unzip it and move the `TabSprite` folder somewhere it can stay, such as your Documents folder. Chrome runs the extension from there, so don't delete it.
3. Open `chrome://extensions` and turn on **Developer mode**.
4. Choose **Load unpacked** and pick the `TabSprite` folder, the one that holds `manifest.json`.

The welcome page helps you connect a model. Read [Stay safe](#stay-safe) before the first task.

### Update

Chrome does not update an extension installed this way.

1. Download and unzip the new version.
2. Replace the old `TabSprite` folder with the new one, **in the same place and with the same name**. In another place Chrome treats it as a new extension, without your settings and chats.
3. Click the reload button on TabSprite's card in `chrome://extensions`.

Don't remove the extension to update it: that deletes its settings, API keys and chats.

## Build from source

You need [Node.js](https://nodejs.org) 24 LTS (24.22.1 or later) and pnpm 10.34.7.

```bash
git clone https://github.com/tabsprite/tabsprite.git
cd tabsprite/extension
npm install -g pnpm@10.34.7
pnpm install
pnpm build
```

Then open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the `extension/dist` folder. The welcome page helps you connect a model.

## Stay safe

The agent acts in your browser with your logins.

- **Use a separate Chrome profile** that is signed in only to the sites you want it to use.
- **Keep Ask mode on**, the default. It asks before a change it detects, such as submitting, sending, deleting or uploading. Detection is best effort, so watch what it does.
- **"Allow" on a site turns those questions off for that site**, in Ask mode too.
- Payments, passwords and granting access to an account are steps the agent hands to you.
- The pages it works on are sent to the model provider you choose. With a local model they stay on your computer.

[extension/PRIVACY.md](extension/PRIVACY.md) says what data leaves your browser and where it goes.

## Repository

| Path | What it is |
| --- | --- |
| [`extension/`](extension) | The Chrome extension: a fork of Nanobrowser, kept in sync with `git subtree` |
| [`AGENTS.md`](AGENTS.md) | Scope, architecture, security rules and working rules, for contributors and AI coding assistants |

The other documents in `extension/`, such as its README and contributing guide, are Nanobrowser's own and describe that project.

## Contributing

Issues and pull requests are welcome. Please read [AGENTS.md](AGENTS.md) first, and open an issue before a larger change. In `extension/`, `pnpm prettier`, `pnpm lint`, `pnpm type-check` and `pnpm test` should pass.

## Credits and licence

TabSprite is based on [Nanobrowser](https://github.com/nanobrowser/nanobrowser), and most of the code is the work of its contributors. TabSprite is an independent project, not affiliated with or endorsed by Nanobrowser.

Licensed under the [Apache License 2.0](LICENSE). See also [NOTICE](NOTICE).
