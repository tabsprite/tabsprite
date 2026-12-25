# Privacy Policy for TabSprite

## Introduction

[TabSprite](https://github.com/tabsprite/tabsprite) is a lightweight, open-source AI agent that runs inside Chrome. This Privacy Policy explains how it handles your data.

## Open source

TabSprite is licensed under the Apache License 2.0. All source code is public in our [GitHub repository](https://github.com/tabsprite/tabsprite), so you can check everything this policy says.

## At a glance

TabSprite keeps its data in your browser and sends it only to services you chose, including your AI provider and your own Telegram bot. The [experimental ChatGPT plan connection](#experimental-chatgpt-plan-connection) also uses a local credential store on your Mac, if you set it up. We, the developers, receive none of this data. If you connect Telegram with a QR code, our [pairing service](#connecting-with-a-qr-code) briefly handles your Telegram ID, name and username and the new bot's token.

| Data | What it is | Where it is kept | Who it is sent to |
| --- | --- | --- | --- |
| Personally identifiable information | The name and ID of your Telegram account; names, addresses and the like in your messages or on the pages of a task | Your browser | Your AI provider and your Telegram bot, as part of a task. Our pairing service, only with a QR code: your Telegram ID, name and username |
| Authentication information | Your API keys and your bot's token | Your browser, not encrypted | Each key only to its own provider, the token only to Telegram. Our pairing service, only with a QR code: the bot's token |
| Personal communications | What you write to the agent, in the side panel or over Telegram; emails or messages on the pages of a task | Your browser | Your AI provider and your Telegram bot |
| Web history | The addresses and titles of the tabs of a task. Not your other browsing | Your browser, in the conversation | Your AI provider. Your Telegram bot gets the sites a task opens, and any address the agent's messages contain |
| Website content | The text and pictures of the pages of a task, and files you attach | Your browser, in the conversation | Your AI provider; the agent's answers, and screenshots, to your Telegram bot: those you ask for, and one with each question whether a step pays or grants access, unless you turn that off |

TabSprite does not record your own typing, clicks, scrolling or mouse movements. It does not ask for or work out your location, and does not look up your IP address. With each request the AI provider is told the date, the time and your browser's time zone, so that the agent understands words like "tomorrow". Like any website, the services it connects to can see the IP address a request comes from; our pairing service neither stores nor logs it.

## What stays in your browser

- TabSprite runs in your browser. There is no TabSprite account, and no server of ours sees your tasks, the pages or the results. The one service we run helps to connect Telegram with a QR code; [see below](#connecting-with-a-qr-code).
- Your conversations, attachments, saved shortcuts, custom instructions, site settings and other settings are stored locally in your browser.
- Your logins and cookies never leave your browser through TabSprite.
- The values of password, payment-card and one-time-code fields are hidden from the AI model.

## What is sent to the TabSprite project

Nothing, unless you connect Telegram with a QR code; [what our pairing service handles then](#connecting-with-a-qr-code) is described below. The official builds of TabSprite contain no analytics key, so they send no usage data to anyone.

TabSprite is based on [Nanobrowser](https://github.com/nanobrowser/nanobrowser), whose analytics code is still in the source: a daily count of users and usage counts. Without a key it sends nothing, and its switches are hidden. If someone builds the extension with their own PostHog key, that build sends them this data, and shows switches to turn it off in Settings → Data.

## What is sent to the providers you choose

To work, TabSprite sends data directly from your browser to the AI providers you set up:

- **Your model provider** (for example Anthropic, OpenAI, Google, OpenRouter, or a local server such as Ollama): your messages, your attachments, the content of the tabs the agent works in, for models that can see images, screenshots of those tabs, and the date, time and time zone.
- **Your voice model provider** (OpenAI or Google), only if you turn on voice input: the audio of each recording. Recordings are not kept.

Before a step whose name has to do with paying, granting access, deleting, or sending and saving, a separate short request can ask the same model what the step does. It holds your last message, the page's address, the button or link with its address, any amount beside it and the text around it.

How these providers handle your data is governed by their own privacy policies. On the free tier of Google's Gemini API, which **Free start with a Gemini API key** sets up, Google may use what is sent to improve its products, and people may read some of it; its [terms](https://ai.google.dev/gemini-api/terms) say how, and where this does not apply. If you use a local model, the data stays on your computer.

## Experimental ChatGPT plan connection

When you choose a ChatGPT plan model for a task, everything the task sends to its model goes to OpenAI through the local program: your messages, including those from Telegram, the files you attach, the addresses, titles, text and screenshots of the task's pages, and the results of the agent's actions. The local program passes this on without storing it. Other models do not use it.

The optional [installer](../packages/README.md#install) records the IDs of the TabSprite extensions it serves and the local program's path on your Mac. The registration applies across Chrome profiles for the same macOS user, but each profile uses only the ChatGPT and Google account signed in to there. When you connect, the host reports its version to the settings page. Updating or removing the program leaves your account files in place.

On macOS, TabSprite asks for native messaging access when you click **Connect TabSprite Helper**. TabSprite Helper is a separate program on your Mac, called the local program below. When you choose **Continue with ChatGPT**, OpenAI handles sign-in and consent. The local program receives the callback on a temporary loopback port and validates the returned identity. It stores the registration, a random host identifier, the verified subject, the account's email address while you are signed in and the session credentials in an owner-only file under `~/Library/Application Support/TabSprite/ChatGPT/`. This file is outside Chrome and is not separately encrypted. For finding faults, `helper.log` in the same folder records steps, error types and HTTP statuses, never credentials, account details or content. It stays on your Mac.

Chrome stores an opaque registration reference. The extension receives sign-in and permission status, the account's email address, which Settings shows and Chrome does not store, available model names and the model's responses. The program sends authenticated model list requests directly to OpenAI. **Test** sends two sample turns with a generated color square and a simulated tool result. These requests can consume ChatGPT usage or available credits. The test sends no browsing history, page content, real screenshots or Telegram tasks.

Sign out in the ChatGPT plan section before uninstalling. The local program attempts remote revocation and removes session credentials locally. It retains the registration mapping for later sign-in. Clearing browser data or uninstalling the extension leaves the host and its files in place. See the [host removal instructions](../packages/README.md#removal).

## Experimental Google account connection (Antigravity)

Settings → Google account can set up Google's command line program `agy` on your Mac, through the same local program. When you click **Download and install agy**, the local program downloads it from Google, checks Google's signature and puts it in `~/.local/bin`. Like any download, this shows Google your IP address. When you click **Sign in with Google**, TabSprite opens the Google sign-in page that `agy` names in a new tab, and Google's page to verify the account if Google asks for that. `agy` receives the answer on a temporary loopback port and keeps the credentials itself. Each Chrome profile has its own sign-in, which `agy` stores in a folder under `~/Library/Application Support/TabSprite/Antigravity/` that only your macOS user can open. Like the ChatGPT file, it is not separately encrypted. **Sign out** has `agy` remove it. Chrome stores only the folder's random name. TabSprite does not read the credentials. The extension learns only whether `agy` is installed, its version, whether it is signed in, the email address of the account and which models it lists. Settings shows the address so that you can tell your accounts apart; Chrome does not store it, and it is not sent anywhere. `agy` is Google's program, under Google's terms and privacy policy, and stays on your Mac when you remove TabSprite.

When you open **Usage and context** in Settings or in the side panel, `agy` asks Google how much of your quota is left, and the extension shows it without storing it.

**Test** beside a model sends one small task to Google through `agy`: a generated color square, a fixed prompt and a simulated tool result. It can use some of your quota, and sends nothing of your browser.

When you choose a model of your Google account for a task, everything the task sends to its model goes to Google through `agy`: your messages, including those from Telegram, earlier messages of the conversation, your custom instructions, the files you attach, the addresses, titles, text and screenshots of the task's pages, and the results of the agent's actions. While the task runs, `agy` keeps this in a temporary folder that only your macOS user can read. The local program deletes the folder when the task ends, or at the next task if it was cut off. TabSprite starts `agy` with its telemetry turned off. Google's terms say how Google uses what it receives to provide the service. Antigravity's own **Enable Telemetry** setting, on other uses of `agy` or the Antigravity app, is yours to change there.

## What is sent to Telegram

Nothing, unless you connect a Telegram bot in Settings → Telegram. Then your browser talks directly to Telegram's Bot API (`api.telegram.org`), with no server of ours in between. Only connecting with a QR code uses one, as described below.

- **Received from Telegram:** the messages sent to your bot. Only those of the one account you paired are used. Messages that start or continue a task, including answers to the agent's questions, also go to your model provider.
- **Model selection.** When you use `/model`, your browser sends Telegram the names of configured models, provider names when more than one provider has eligible models, and the current and available reasoning effort settings where supported. The menu does not include your API keys.
- **Sent to Telegram:** the agent's answers, which can contain content of the pages it worked on; short status messages; the steps of a task, with the sites it opens, the buttons and fields it uses, the keys it presses and what it looks for on a page, but not what it types or full addresses; and, when the agent waits for you, its question, or the action it wants to take: the button or field, the site, the address a form goes to, the agent's purpose, and why the model could not tell what the action does. A screenshot of the task's page is sent when you send `/shot`, with the page's title and site, and when the agent cannot tell whether a step pays for something or grants access and asks you, with the site. You can turn the second one off in Settings → Telegram. Password fields and other values hidden from the agent are painted over; everything else on the page is visible in it.
- **Stored in your browser:** the bot's token, the name and ID of the bot and of your Telegram account, the IDs of recent messages, and the ID of the message that shows a task's progress. The token is not encrypted.

Bot chats are not end-to-end encrypted. Telegram stores the messages under [its own privacy policy](https://telegram.org/privacy). Disconnecting the bot removes the token and the pairing from your browser; the chat stays in Telegram until you delete it there.

### Connecting with a QR code

This uses TabSprite's pairing service, which runs on Cloudflare. A bot token you paste yourself never goes there.

- When you scan the code, Telegram creates a bot that belongs to you and is managed by TabSprite's manager bot. Telegram tells the service the bot's name and ID, and your Telegram ID, name and username.
- The service hands these and the bot's token to your browser, and then deletes them. Unclaimed, they are deleted after ten minutes. It keeps only that the code was used.
- The manager bot can get your bot's token again later, so you trust whoever runs the service not to do that. If you would rather not, paste a token from @BotFather.
- Your tasks, the results and the screenshots never pass through the service.

## API keys

- You provide your own API keys.
- Keys are stored locally in your browser, and are sent only to their own provider.
- Keys are never included in exports and never written to logs.

## How your data is used

TabSprite uses data only to do the tasks you give it. The data goes only to the services named above, and only as far as a task or a feature you turned on needs it. It is never sold, never used for advertising or to judge creditworthiness, and nobody at the TabSprite project reads it.

The use of information received from Google APIs will adhere to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements.

## Your control

- Delete a conversation at any time, or delete all your data in Settings → Data.
- Uninstall the extension to remove all its local data.

## Changes to this policy

We may update this policy. Changes are published in the GitHub repository.

## Contact

Questions or concerns? Write to [support@tabsprite.com](mailto:support@tabsprite.com), or open an issue in the [GitHub repository](https://github.com/tabsprite/tabsprite/issues). Issues are public: do not put private information in them.

Last updated: December 24, 2026
