<h1 align="center"><img src="assets/logo-horizontal.svg" width="274" alt="TabSprite"></h1>

<p align="center"><strong>Your AI browser agent, always within reach.</strong></p>

<p align="center">
  <a href="https://chrome.tabsprite.com"><strong>Install from the Chrome Web Store</strong></a> ·
  <a href="https://github.com/tabsprite/tabsprite/releases/latest">GitHub Releases</a> ·
  <a href="https://toney.pro/notes/tabsprite-remote-browser-agent.html">Engineering notes</a>
</p>

<p align="center">
  <a href="https://github.com/tabsprite/tabsprite/actions/workflows/ci.yml"><img src="https://github.com/tabsprite/tabsprite/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main"></a>
  <a href="LICENSE">Apache 2.0</a>
</p>

TabSprite is a lightweight, open-source AI agent that runs right inside Chrome. Built on [Nanobrowser](https://github.com/nanobrowser/nanobrowser), it uses the model you choose and works on sites where you're already signed in.

**“When will my order arrive?”** Ask in Chrome's side panel at your desk, or send the same question over Telegram on your way home. TabSprite can look up your order and reply with the delivery date.

To use TabSprite from your phone, leave Chrome open and your computer awake.

## See it in action

In this example, TabSprite opens a contact form and pauses before sending a message. The Telegram chat shows what it did, where the form will go and the choice to **Allow** or **Deny** the submission.

<p align="center">
  <img src="assets/tabsprite-telegram-approval.webp" width="320" alt="TabSprite in Telegram shows three steps on toney.pro and asks for approval before sending the contact form to formspree.io.">
</p>

Try a task of your own on a site you use.

- “Compare these two laptops and tell me which has the longer battery life.”
- “Check my bookings and find the cancellation deadline for my next trip.”
- “Find open appointments next Thursday afternoon. Show me the options before booking.”

## Features

- **Work in your own browser.** TabSprite reads pages, follows links, compares information across tabs and fills in forms using your existing sign-ins.
- **Stay connected.** Pair your own Telegram bot to send tasks, follow progress, answer questions and get results on your phone.
- **Choose your model.** Use a cloud provider with your API key or a local model through Ollama or LM Studio. On a Mac with Apple silicon, you can also use your ChatGPT plan or your Google account (experimental): **Settings → ChatGPT plan** and **Settings → Google account** have the download and the steps.
- **Review changes.** In Ask mode, TabSprite asks before changes it detects, such as submitting a form. Detection is best effort. [Site permissions](#stay-safe) can change when it asks.
- **Handle sensitive steps yourself.** Payments, sign-ins, passwords and account access requests go back to you at the computer. When TabSprite can't tell whether a step is a payment or grants access, it asks you first, also in Telegram.

## Install

1. On a computer with Chrome 125 or later, [install TabSprite](https://chrome.tabsprite.com) or [search for TabSprite in the Chrome Web Store](https://chromewebstore.google.com/search/TabSprite). Chrome updates store installations automatically.
2. Follow the welcome page to connect a model. Read [Stay safe](#stay-safe) before your first task.
3. Open the side panel on a page and ask “Summarize this page in three sentences.”
4. To send tasks from your phone, [connect Telegram](#connect-telegram). You can skip this step and use the side panel on its own.

### Install manually from GitHub

1. Open [Releases](https://github.com/tabsprite/tabsprite/releases) and download `tabsprite-<version>.zip` from the newest release. The “Source code” files cannot be installed as they are.
2. Unzip it and move the `TabSprite` folder somewhere it can stay, such as your Documents folder.
3. Open `chrome://extensions` and turn on **Developer mode**.
4. Choose **Load unpacked** and pick the `TabSprite` folder, the one that holds `manifest.json`.

### Update

For a manual installation, download and unzip the new version. Replace the old `TabSprite` folder with the new one **in the same place and with the same name**. Then click the reload button on TabSprite's card in `chrome://extensions`.

Moving the folder can make Chrome treat it as a new extension. Don't remove the extension to update it. Removing it deletes your settings, API keys and chats.

## Connect Telegram

1. Open **Settings → Telegram** in TabSprite and choose **Connect with a QR code**.
2. Scan the code with your phone. When Telegram offers to create a bot, keep the suggested username and confirm.
3. Back on the computer, check that the account shown is yours and choose **Yes, connect it**. If the bot doesn't write to you, open it and press **Start**.

The [pairing service](worker/README.md) hands the bot's token to your browser and could retrieve it again later. Your tasks, results and screenshots never pass through that service.

### Without the pairing service

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot` and follow its steps.
2. In TabSprite's Telegram settings, choose **Use a bot token instead**, paste the token BotFather gave you and choose **Connect**.
3. Open the link it shows and press **Start**, or send the bot the `/start` message from the page.

### Use it

Send your bot a task in a private chat. It accepts tasks only from your paired account. TabSprite works in a background tab and updates one progress message as it goes. If the agent asks a question, your next message is the answer. Never send passwords, codes or card numbers.

When a reply includes a link, you can see the site it points to. Tables appear as lists. If your bot has threads enabled, each thread keeps its own conversation.

| Command | What it does |
| --- | --- |
| `/status` | Show the current task's progress. |
| `/shot` | Send a screenshot of the task's page to this chat. |
| `/stop` | Stop the current task. |
| `/new` | Stop any running task in this conversation and start a new conversation. |
| `/model` | Choose a configured model or adjust reasoning effort where supported. Changes during a task apply to the next one. |
| `/help` | List the commands. |

The `/model` menu shows model names, provider names when needed and supported reasoning settings in Telegram.

**Approvals.** Remote tasks always run in Ask mode. When TabSprite asks about a change, review the action and destination before choosing **Allow** or **Deny**. **Allow on this site** appears only when the site setting can be remembered. Sensitive steps have no approval buttons in Telegram.

**Screenshots.** TabSprite sends a screenshot to Telegram when you ask, and when it can't tell whether a step pays for something or grants access and asks you. You can turn the second one off in **Settings → Telegram**. It covers password fields and other values hidden from the agent. Everything else on the page is visible. Telegram stores the picture like any message. A page waiting for an answer can't be captured.

## How it works

The side panel and Telegram both send tasks to the same agent in your Chrome extension. The extension checks Telegram for messages directly, applies your site rules and uses your chosen model to decide what to do in the browser. Tasks started in the side panel keep their questions and results there.

[Read how TabSprite was built](https://toney.pro/notes/tabsprite-remote-browser-agent.html) for the design choices behind model selection, Telegram pairing and approvals.

## Stay safe

The agent acts in your browser with your logins.

- **Use a separate Chrome profile** signed in only to the sites you want the agent to use.
- **Keep Ask mode on**, the default. It asks before changes it detects, such as submitting, sending, deleting or uploading. Detection is best effort, so watch what it does.
- **Allowing a site skips future prompts for those changes on that site**, even in Ask mode. Payments, passwords and granting account access still require you at the computer.
- **Anyone who can use your paired Telegram account can use this browser.** Turn on Telegram's two-step verification. Bot chats are not end-to-end encrypted. If you lose your phone, choose **Disconnect** in TabSprite's Telegram settings.
- **Check what you share.** Page content goes to the model provider you choose. With a local model, that processing happens on your computer. Messages and screenshots exchanged through Telegram still pass through Telegram.

See the [privacy policy](extension/PRIVACY.md) for details on what leaves your browser and where it goes.

## FAQ

### Does my computer need to stay on?

Yes. Chrome must be open and the computer awake to run tasks. Telegram keeps undelivered updates for [up to 24 hours](https://core.telegram.org/bots/api#getting-updates), so a task sent while Chrome is closed may run when it reopens. After a quiet spell, it can take up to 30 seconds to pick up your first message.

### Can I use TabSprite without Telegram?

Yes. Use the Chrome side panel for the entire task, including questions and approvals.

### Can I use a local model?

Yes. Connect Ollama or LM Studio in **Settings → Providers**. For a first test, ask the agent to summarize a page you have open.

### Is TabSprite free?

TabSprite itself is completely free and open source. Your model provider may charge for usage. Without a subscription, use Google's free quota: on a Mac with Apple silicon, choose **Free start with Google** and sign in with a Google account. On other computers, choose **Free start with a Gemini API key**. With the free key, Google may use what you send to improve its products, so keep private pages out of it.

### How is TabSprite related to Nanobrowser?

TabSprite builds on Nanobrowser's browser agent, side panel and model integrations. It adds the option to work with that agent from your phone through Telegram.

## Build from source

Use [Node.js](https://nodejs.org) 24 LTS (24.22.1 or later) and pnpm 10.34.7.

```bash
git clone https://github.com/tabsprite/tabsprite.git
cd tabsprite/extension
corepack enable
pnpm install
pnpm build
```

Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the `extension/dist` folder.

## Repository

| Path | What it contains |
| --- | --- |
| [`extension/`](extension) | The Chrome extension, including the [Telegram integration](extension/src/telegram). The Nanobrowser fork is kept in sync with `git subtree`. |
| [`worker/`](worker) | The optional QR pairing service. |
| [`packages/`](packages) | Shared protocol and experimental macOS helper for running tasks on a ChatGPT plan or Google's Antigravity CLI. |
| [`installers/macos/`](installers/macos) | Per-user installation and updates for the optional helper. See the [local setup instructions](packages/README.md). |
| [`AGENTS.md`](AGENTS.md) | Architecture, security rules and guidance for contributors. |

The other documents in `extension/`, such as its README and contributing guide, are Nanobrowser's own and describe that project.

## Contributing

Issues and pull requests are welcome. Please read [AGENTS.md](AGENTS.md) first, and open an issue before a larger change. In `extension/`, `pnpm prettier`, `pnpm lint`, `pnpm type-check` and `pnpm test` should pass.

## Credits and licence

TabSprite is based on [Nanobrowser](https://github.com/nanobrowser/nanobrowser), and most of the code is the work of its contributors. TabSprite is an independent project, not affiliated with or endorsed by Nanobrowser.

Licensed under the [Apache License 2.0](LICENSE). See also [NOTICE](NOTICE).
