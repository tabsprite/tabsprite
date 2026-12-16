// What the Telegram remote control keeps: one object under `na.telegram` in chrome.storage.local. Only the worker writes
// it; the settings page reads it and asks the worker for changes. Like the model keys, the token is stored unencrypted.
import { createStorage } from '@src/store/storage';
import type { QrView } from './pairing';

export const TELEGRAM_KEY = 'na.telegram';

/** Why receiving stopped until the user acts: the token is not valid, or the bot is in use somewhere else. */
export type TelegramProblem = 'unauthorized' | 'conflict';

export interface TelegramState {
  token: string;
  bot: { id: number; username: string };
  /** The one Telegram user who may use the bot; null until pairing. */
  owner: { id: number; name: string } | null;
  /** The one-time code that makes its sender the owner. */
  pairing: { code: string; expiresAt: number } | null;
  /** The next update to ask Telegram for. It moves only after an update was handled. */
  offset: number;
  /** When the last update was handled. */
  updatedAt: number;
  /** The updates handled last: Telegram can deliver one twice, and its IDs do not always go up. */
  recent: number[];
  /** The conversation the owner's messages go to; null starts a new one. */
  conversationId: string | null;
  /** A message whose result the owner has not been told yet. */
  task: RemoteTask | null;
  /** The message that still says a run is going on. Absent in a state stored before there was one. */
  progress?: number | null;
  problem: TelegramProblem | null;
}

export interface RemoteTask {
  id: string;
  conversationId: string | null;
}

export const PAIRING_MS = 10 * 60_000;
export const RECENT_UPDATES = 200;

export const telegramStorage = createStorage<TelegramState | null>(TELEGRAM_KEY, null, { liveUpdate: true });

let writes: Promise<unknown> = Promise.resolve();

/** Writes one after another, each on what is stored then, so none is lost. */
function inOrder<T>(write: () => Promise<T>): Promise<T> {
  const result = writes.then(write);
  writes = result.catch(() => undefined);
  return result;
}

export function replaceState(state: TelegramState | null): Promise<void> {
  return inOrder(() => telegramStorage.set(state));
}

/** Changes the stored state, unless the bot was disconnected or replaced since `token` was read. */
export function updateState(token: string, change: (state: TelegramState) => TelegramState): Promise<void> {
  return inOrder(async () => {
    const state = await telegramStorage.get();
    if (state?.token === token) await telegramStorage.set(change(state));
  });
}

const OFFSET_VALID_MS = 6 * 86_400_000;

/**
 * The offset to ask with; 0 for none. After a week without updates Telegram picks the next ID at random, perhaps below
 * the offset, so an old offset is left out. What was handled is confirmed by then, and `recent` covers the rest.
 */
export const offsetOf = (state: TelegramState, now = Date.now()): number =>
  now - state.updatedAt > OFFSET_VALID_MS ? 0 : state.offset;

/** A new pairing code, in the characters a t.me start link allows. */
export function newPairing(now = Date.now()): NonNullable<TelegramState['pairing']> {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const code = btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_');
  return { code, expiresAt: now + PAIRING_MS };
}

export const isPairing = (state: TelegramState, now = Date.now()): boolean =>
  !state.owner && !!state.pairing && state.pairing.expiresAt > now;

/** The settings page's requests to the worker, answered with a `TelegramReply`. */
export const TELEGRAM_REQUEST = 'na.telegram';

export type TelegramRequest =
  | { op: 'connect'; token: string }
  | { op: 'new-code' }
  | { op: 'retry' }
  | { op: 'disconnect' }
  /** Shows a QR code, looks whether it was scanned, connects the account that did, or gives it up. */
  | { op: 'qr-start' | 'qr-poll' | 'qr-confirm' | 'qr-cancel' };

export type TelegramReply =
  { ok: true; qr?: QrView } | { ok: false; error: 'token' | 'network' | 'service' | 'failed' };
