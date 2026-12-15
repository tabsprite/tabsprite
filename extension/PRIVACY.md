# Privacy Policy for TabSprite

## Introduction

[TabSprite](https://github.com/tabsprite/tabsprite) is an open-source AI web automation extension for Chrome and Edge. This Privacy Policy explains how it handles your data.

## Open source

TabSprite is licensed under the Apache License 2.0. All source code is public in our [GitHub repository](https://github.com/tabsprite/tabsprite), so you can check everything this policy says.

## What stays in your browser

- TabSprite runs entirely in your browser. There is no TabSprite server, and no account.
- Your conversations, attachments, saved shortcuts, custom instructions, site settings and other settings are stored locally in your browser.
- Your logins and cookies never leave your browser through TabSprite.
- The values of password, payment-card and one-time-code fields are hidden from the AI model.

## What is sent to the TabSprite project

Nothing. The official builds of TabSprite contain no analytics key, so they send no usage data to anyone.

TabSprite is based on [Nanobrowser](https://github.com/nanobrowser/nanobrowser), whose analytics code is still in the source: a daily count of users and usage counts, with switches for both in Settings → Data and one on the welcome page. Without a key, nothing is sent whichever way the switches are set. Someone who builds the extension with their own PostHog key would receive that data.

## What is sent to the providers you choose

To work, TabSprite sends data directly from your browser to the AI providers you set up, and only to them:

- **Your model provider** (for example Anthropic, OpenAI, Google, OpenRouter, or a local server such as Ollama): your messages, your attachments, the content of the tabs the agent works in, and, for models that can see images, screenshots of those tabs.
- **Your voice model provider** (OpenAI or Google), only if you turn on voice input: the audio of each recording. Recordings are not kept.

How these providers handle your data is governed by their own privacy policies. If you use a local model, the data stays on your computer.

## API keys

- You provide your own API keys.
- Keys are stored locally in your browser, and are sent only to their own provider.
- Keys are never included in exports and never written to logs.

## Your control

- Delete a conversation at any time, or delete all your data in Settings → Data.
- Uninstall the extension to remove all its local data.

## Changes to this policy

We may update this policy. Changes are published in the GitHub repository.

## Contact

Questions or concerns? Open an issue in the [GitHub repository](https://github.com/tabsprite/tabsprite/issues). Do not put private information in it.

Last updated: December 15, 2026
