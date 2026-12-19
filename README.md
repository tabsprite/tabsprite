# TabSprite

TabSprite is an open-source Chrome extension with an AI agent that works in your own browser, on the sites you are already logged in to. You can send it tasks from your phone, over Telegram, and get the results back there.

You bring your own model: a cloud provider with your API key, or a local server such as Ollama or LM Studio.

[Install TabSprite from the Chrome Web Store](https://chrome.google.com/webstore/detail/ifkajnghfflmanbonidhmaihaifheggp)

## Status

| Part | State |
| --- | --- |
| Browser agent, side panel, model providers | Works; inherited from Nanobrowser |
| Connecting a Telegram bot with your own bot token | Works |
| Connecting by QR code | Works |
| Tasks and their results over Telegram | Works |
| Progress over Telegram | Works |
| Screenshots over Telegram, when you ask for one | Works |
| Approving or declining changes, and answering the agent's questions, from Telegram | Works |

## Install

You need Chrome 125 or later on a computer.

[Install TabSprite from the Chrome Web Store](https://chrome.google.com/webstore/detail/ifkajnghfflmanbonidhmaihaifheggp). The current store version (0.2.2) is unlisted, so use this direct link. Chrome updates store installations automatically.

The welcome page helps you connect a model. Read [Stay safe](#stay-safe) before the first task.

### Install manually from GitHub

1. Open [Releases](https://github.com/tabsprite/tabsprite/releases) and download `tabsprite-<version>.zip` from the newest one. The "Source code" files there cannot be installed as they are.
2. Unzip it and move the `TabSprite` folder somewhere it can stay, such as your Documents folder. Chrome runs the extension from there, so don't delete it.
3. Open `chrome://extensions` and turn on **Developer mode**.
4. Choose **Load unpacked** and pick the `TabSprite` folder, the one that holds `manifest.json`.

### Update

For a manual installation, update the unpacked extension yourself.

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

## Connect Telegram

1. In TabSprite, open **Settings → Telegram** and choose **Connect with a QR code**.
2. Scan the code with your phone. Telegram offers to create a bot for you: keep the suggested username and confirm.
3. Back on the computer, check that the account shown is yours and choose **Yes, connect it**. The bot now obeys your account only. If it doesn't write to you, open it and press **Start**.

The code goes through TabSprite's [pairing service](worker/README.md), which hands over the bot's token and could get it again later. Your tasks and results never pass through it.

### Without the pairing service

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot` and follow its steps.
2. In TabSprite, open **Settings → Telegram**, choose **Use a bot token instead**, paste the token BotFather gave you and choose **Connect**.
3. Open the link it shows and press **Start**, or send the bot the `/start` message from the page. The bot now obeys your account only.

### Use it

Send the bot a task in plain words. If your bot has threads enabled, each thread keeps its own conversation. The answer comes back with its bold text, links and code; a link shows its site, and a table becomes a list. One message shows the last steps and is updated as the task goes on. `/status` tells what the task is doing, `/shot` sends a screenshot of its page, `/stop` stops it, `/new` starts a new conversation.

Send `/model` to choose a model you configured in Settings or adjust reasoning effort if the model supports it. If a task is running, the change takes effect on the next task. The menu shows model names, provider names when needed, and reasoning settings in Telegram.

Tasks run in a background tab, always in Ask mode.

- Before it submits, sends, deletes or uploads something, the bot says what and where, with **Allow**, **Allow on this site** (unless the site is set to always ask) and **Deny** buttons.
- When the agent has a question, your next message is the answer. Don't send passwords, codes or card numbers.
- Payments, passwords, sign-ins and granting access have no buttons. The bot asks you to do them at the computer.

Screenshots are sent only when you ask. Password fields and other values the agent may not see are painted over, and everything else on the page is visible. Telegram stores the pictures like any message. While the page waits for an answer, it cannot be captured.

Tasks you start in the side panel stay there: their questions and results don't go to Telegram.

Chrome must be open and the computer awake. Telegram keeps messages for up to 24 hours, and TabSprite carries them out when Chrome is back. After a quiet spell the first message can take 30 seconds to arrive.

## Stay safe

The agent acts in your browser with your logins.

- **Use a separate Chrome profile** that is signed in only to the sites you want it to use.
- **Keep Ask mode on**, the default. It asks before a change it detects, such as submitting, sending, deleting or uploading. Detection is best effort, so watch what it does.
- **"Allow" on a site turns those questions off for that site**, in Ask mode too.
- Payments, passwords and granting access to an account are steps the agent hands to you.
- **With Telegram connected, whoever can use your Telegram account can use this browser.** Turn on Telegram's two-step verification. Bot chats are not end-to-end encrypted. If you lose your phone, choose Disconnect in Settings → Telegram.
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
