# Pairing service

A Cloudflare Worker that lets TabSprite connect Telegram with a QR code. It hands the token of a newly created bot to the browser that showed the code, and does nothing else. No task, result or screenshot passes through it.

## How it works

1. The extension makes a random secret and shows `https://t.me/newbot/<manager bot>/tabsprite_<nonce>_bot`. The nonce is the start of the secret's SHA-256 hash.
2. The user scans the code, and Telegram creates a bot that belongs to them and is [managed](https://core.telegram.org/bots/features#managed-bots) by the manager bot.
3. Telegram tells this service (`POST /telegram`). It fetches the new bot's token, lets only the bot's owner write to the bot, and keeps the token for at most ten minutes.
4. The extension asks with its secret (`POST /claim`). It gets the token and the account that created the bot, once, and the token is deleted here.
5. The extension connects only after the user confirms that the account is theirs.

A nonce works once. Telegram reports later changes of a token or an owner the same way, and those must not reach whoever once had the QR code. That a nonce was used stays stored; nothing else does. Nothing is logged.

**The manager bot's token can fetch the token of every bot created through it, at any time.** It is the most sensitive secret of the project. Keep it in the Worker's secrets only, and turn on two-step verification for the Telegram account that owns the manager bot and for the Cloudflare account.

## Deploy

You need a Cloudflare account (the free plan is enough), Node.js 24 and pnpm, and a bot with **Bot Management Mode** turned on in the [@BotFather](https://t.me/BotFather) Mini App. Use a bot that does nothing else: this service takes over its webhook.

`wrangler.jsonc` names TabSprite's own domain in `routes`. To run your own service, put a domain of yours there, or remove the line to use only the `workers.dev` address.

Run these in `worker/`:

```bash
pnpm install
pnpm exec wrangler login
pnpm run deploy
```

The last one prints the service's address, `https://tabsprite-pairing.<your subdomain>.workers.dev`. Make a webhook secret and keep it for the next steps:

```bash
openssl rand -hex 32
```

Store both secrets. Each command asks for the value, so it stays out of your shell history:

```bash
pnpm exec wrangler secret put MANAGER_TOKEN     # the manager bot's token from @BotFather
pnpm exec wrangler secret put WEBHOOK_SECRET    # the value you just made
```

Point the manager bot at the service. It asks for the same two values:

```bash
pnpm run webhook https://tabsprite-pairing.<your subdomain>.workers.dev
```

Check it: `https://tabsprite-pairing.<your subdomain>.workers.dev/manager` shows the manager bot's username.

The extension uses the project's own service unless a build names another. To use yours:

```bash
cd ../extension
VITE_PAIRING_URL=https://tabsprite-pairing.<your subdomain>.workers.dev pnpm build
```

## If the manager bot's token leaks

1. Revoke it in @BotFather (`/revoke`), store the new one with `wrangler secret put MANAGER_TOKEN`, and run `pnpm run webhook` again.
2. Treat the token of every bot created through it as leaked. Tell users to disconnect in Settings → Telegram control, revoke their bot's token in @BotFather, and connect again.

## Develop

`pnpm test` runs the unit tests with a fake Telegram. `pnpm dev` runs the service locally; put the secrets for it in `.dev.vars`, which git ignores.
