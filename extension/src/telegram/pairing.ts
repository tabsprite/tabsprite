// Connecting with a QR code: Telegram creates a bot for whoever scans it, and the pairing service (worker/) hands over
// its token. The service finds the token by the bot's username, which has a part of a hash in it; only this browser
// has the secret behind the hash. Nothing is connected until the user says that the account is theirs.
import { isToken, botIdOf } from './bot-api';
import type { TelegramState } from './store';

/** The pairing service. A build can name its own, or none (empty): the settings page then only offers the bot token. */
export const PAIRING_URL: string =
  import.meta.env.VITE_PAIRING_URL ?? 'https://tabsprite-pairing.tabsprite.workers.dev';

const KEY = 'na.telegram.qr';
const VALID_MS = 10 * 60_000;

/** A bot that was created with the QR code, and who did it. */
export interface Claim {
  token: string;
  bot: TelegramState['bot'];
  owner: { id: number; name: string; username?: string };
}

interface Pending {
  secret: string;
  link: string;
  expiresAt: number;
  claim?: Claim;
}

/** What the settings page is told: never the secret or the token. */
export interface QrView {
  link: string;
  expiresAt: number;
  /** The one who scanned the code, for the user to confirm. */
  found?: { owner: string; bot: string };
}

// In memory only (storage.session): it outlives a stopped worker and a closed settings page, not the browser.
const stored = async (): Promise<Pending | undefined> =>
  ((await chrome.storage.session.get(KEY)) as Record<string, Pending | undefined>)[KEY];
const store = (pending: Pending) => chrome.storage.session.set({ [KEY]: pending });
export const dropQr = (): Promise<void> => chrome.storage.session.remove(KEY);

const hex = (bytes: Uint8Array) => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');

/** The part of the secret's hash that goes into the bot's username. The service computes the same. */
export async function nonceOf(secret: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return hex(new Uint8Array(hash)).slice(0, 16);
}

async function ask(path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(new URL(path, PAIRING_URL), {
    ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`pairing service: HTTP ${response.status}`);
  return response.status === 204 ? null : response.json();
}

/** Checks what the service sent, or gives null. */
export function readClaim(answer: unknown): Claim | null {
  const { token, bot, owner } = (answer ?? {}) as Partial<Claim>;
  const valid =
    typeof token === 'string' &&
    isToken(token) &&
    bot?.id === botIdOf(token) &&
    /^\w{5,32}$/.test(String(bot.username)) &&
    Number.isSafeInteger(owner?.id) &&
    typeof owner?.name === 'string' &&
    (owner.username === undefined || /^\w{1,32}$/.test(String(owner.username)));
  return valid ? { token, bot: { id: bot.id, username: bot.username }, owner } : null;
}

const viewOf = ({ link, expiresAt, claim }: Pending): QrView => ({
  link,
  expiresAt,
  ...(claim
    ? {
        found: {
          // Anyone can take the user's name; the username is nobody else's.
          owner: claim.owner.username ? `${claim.owner.name} (@${claim.owner.username})` : claim.owner.name,
          bot: claim.bot.username,
        },
      }
    : {}),
});

/** A new QR code; the one before is worth nothing any more. */
export async function startQr(): Promise<QrView> {
  const { username } = (await ask('/manager')) as { username?: string };
  if (!/^\w{5,32}$/.test(String(username))) throw new Error('pairing service: no manager bot');
  const secret = hex(crypto.getRandomValues(new Uint8Array(32)));
  const pending: Pending = {
    secret,
    link: `https://t.me/newbot/${username}/tabsprite_${await nonceOf(secret)}_bot?name=TabSprite`,
    expiresAt: Date.now() + VALID_MS,
  };
  await store(pending);
  return viewOf(pending);
}

/** Looks whether the code was scanned. Undefined when there is none, or it expired. */
export async function pollQr(now = Date.now()): Promise<QrView | undefined> {
  const pending = await stored();
  if (!pending) return undefined;
  if (pending.claim) return viewOf(pending);
  if (pending.expiresAt <= now) {
    await dropQr();
    return undefined;
  }
  // The service may be out of reach for a moment; the page asks again.
  const claim = readClaim(await ask('/claim', { secret: pending.secret }).catch(() => null));
  const current = await stored();
  // Cancelled or replaced meanwhile.
  if (current?.secret !== pending.secret) return current && viewOf(current);
  // The service gives a token out once, so another look at the same time may have it.
  if (!claim) return viewOf(current);
  const found = { ...pending, claim };
  await store(found);
  return viewOf(found);
}

/** The bot that waits for the user's word. */
export const claimed = async (): Promise<Claim | null> => (await stored())?.claim ?? null;
