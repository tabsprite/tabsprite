// Hands the token of a bot that was just created over to the browser that showed the QR code, and does nothing else.
// The browser keeps a random secret. The bot's suggested username, which is public, has only the start of the secret's
// hash, so whoever knows the username cannot claim the token.

export interface Claim {
  token: string;
  bot: { id: number; username: string };
  /** Who created the bot. */
  owner: { id: number; name: string; username?: string };
}

/** One QR code: its bot is stored once, and claimed once. */
export interface PairingStore {
  /** Keeps the claim for ten minutes. Nothing happens when this QR code was used before. */
  put(claim: Claim): Promise<void>;
  /** Gives the claim out and deletes it. */
  take(): Promise<Claim | null>;
  used(): Promise<boolean>;
}

export interface Service {
  managerToken: string;
  webhookSecret: string;
  /** Telegram's address, unless a test has its own. */
  api?: string;
  pairing(nonce: string): PairingStore;
}

interface TelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
}

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'cache-control': 'no-store', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  });

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The part of the secret's hash that is in the bot's username. The extension computes the same. */
export const nonceOf = async (secret: string): Promise<string> => (await sha256(secret)).slice(0, 16);

/** Calls the manager bot. An error never has the address, since the token is in it. */
async function telegram<T>(service: Service, method: string, params: Record<string, unknown> = {}): Promise<T> {
  let body: { ok: boolean; result?: T; error_code?: number };
  try {
    const response = await fetch(`${service.api ?? 'https://api.telegram.org'}/bot${service.managerToken}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(10_000),
    });
    body = await response.json();
  } catch {
    throw new Error(`${method}: Telegram could not be reached`);
  }
  if (!body.ok) throw new Error(`${method}: refused with ${body.error_code}`);
  return body.result as T;
}

/** Telegram says that a bot was created, or that the token or the owner of one changed. */
async function created(service: Service, update: unknown): Promise<void> {
  const event = (update as { managed_bot?: { user: TelegramUser; bot: TelegramUser } } | null)?.managed_bot;
  const nonce = /^tabsprite_([0-9a-f]{16})_bot$/i.exec(event?.bot?.username ?? '')?.[1].toLowerCase();
  if (!event || !nonce) return;
  const pairing = service.pairing(nonce);
  // A later change of the token or the owner must not reach whoever once showed this bot's QR code.
  if (await pairing.used()) return;
  const token = await telegram<string>(service, 'getManagedBotToken', { user_id: event.bot.id });
  // Nobody but its owner can write to the bot. The extension ignores everyone else anyway, so this may fail.
  await telegram(service, 'setManagedBotAccessSettings', { user_id: event.bot.id, is_access_restricted: true }).catch(
    () => undefined,
  );
  const { user, bot } = event;
  await pairing.put({
    token,
    bot: { id: bot.id, username: bot.username! },
    owner: { id: user.id, name: [user.first_name, user.last_name].filter(Boolean).join(' '), username: user.username },
  });
}

async function sameText(a: string, b: string): Promise<boolean> {
  // The hashes take the same time to compare, whatever is in them.
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let difference = 0;
  for (let i = 0; i < x.length; i++) difference |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return difference === 0;
}

const MAX_BODY = 64 * 1024;

async function bodyOf(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return null;
  const text = await request.text();
  try {
    return text.length > MAX_BODY ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

let manager: { token: string; username: string } | undefined;

export async function handle(request: Request, service: Service): Promise<Response> {
  const { pathname } = new URL(request.url);
  try {
    if (request.method === 'GET' && pathname === '/manager') {
      if (manager?.token !== service.managerToken) {
        const { username } = await telegram<TelegramUser>(service, 'getMe');
        manager = { token: service.managerToken, username: username! };
      }
      return reply(200, { username: manager.username });
    }
    if (request.method === 'POST' && pathname === '/claim') {
      const secret = ((await bodyOf(request)) as { secret?: unknown } | null)?.secret;
      if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret)) return reply(400);
      const claim = await service.pairing(await nonceOf(secret)).take();
      return claim ? reply(200, claim) : reply(204);
    }
    if (request.method === 'POST' && pathname === '/telegram') {
      const given = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
      if (!service.webhookSecret || !(await sameText(given, service.webhookSecret))) return reply(403);
      await created(service, await bodyOf(request));
      return reply(200);
    }
    return reply(404);
  } catch {
    // Telegram sends an update again after an error; the extension asks again by itself.
    return reply(502);
  }
}
