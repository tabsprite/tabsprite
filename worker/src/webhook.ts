// Points the manager bot's webhook at the deployed service. Run it after the first deployment, and again after either
// secret changes:
//   pnpm run webhook https://tabsprite-pairing.<your subdomain>.workers.dev
// It asks for the two secrets, so they are in no command line or shell history.
import { createInterface } from 'node:readline';

const address = process.argv[2];
if (!/^https:\/\/[^/]+\/?$/.test(address ?? '')) {
  console.error('Usage: pnpm run webhook https://<the address wrangler printed>');
  process.exit(1);
}

/** Asks without showing what is typed. */
function ask(question: string): Promise<string> {
  process.stdout.write(question);
  const lines = createInterface({ input: process.stdin, terminal: process.stdin.isTTY, output: undefined });
  lines.once('SIGINT', () => process.exit(130));
  return new Promise(resolve =>
    lines.once('line', line => {
      lines.close();
      process.stdout.write('\n');
      resolve(line.trim());
    }),
  );
}

const token = await ask('Manager bot token (hidden): ');
const secret = await ask('Webhook secret, the same as WEBHOOK_SECRET (hidden): ');

async function call(method: string, params: Record<string, unknown> = {}) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  }).catch(() => {
    throw new Error(`${method}: Telegram could not be reached`);
  });
  const body = (await response.json()) as { ok: boolean; result: Record<string, unknown>; description?: string };
  if (!body.ok) throw new Error(`${method}: ${body.description}`);
  return body.result;
}

try {
  const me = await call('getMe');
  if (!me.can_manage_bots) {
    console.error(`@${me.username} cannot manage bots yet: turn on Bot Management Mode in the @BotFather Mini App.`);
    process.exit(1);
  }
  await call('setWebhook', {
    url: new URL('/telegram', address).href,
    secret_token: secret,
    allowed_updates: ['managed_bot'],
  });
  console.log(`@${me.username} now reports to ${new URL(address).host}.`);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
