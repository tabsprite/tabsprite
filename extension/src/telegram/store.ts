// What the Telegram remote control keeps: one object under `na.telegram` in chrome.storage.local. Only the worker writes
// it; the settings page reads it and asks the worker for changes. Like the model keys, the token is stored unencrypted.
import { createStorage } from '@src/store/storage';
import type { LivePair } from '@src/store/types';
import type { QrView } from './pairing';

export const TELEGRAM_KEY = 'na.telegram';

/** Why receiving stopped until the user acts: the token is not valid, or the bot is in use somewhere else. */
export type TelegramProblem = 'unauthorized' | 'conflict';

export interface ThreadState {
  /** The conversation the owner's messages go to; null starts a new one. */
  conversationId: string | null;
  /** A message whose result the owner has not been told yet. */
  task: RemoteTask | null;
  /** The message that still says a run is going on. Absent in a state stored before there was one. */
  progress?: number | null;
  /** The model chosen with `/model` before this thread has a conversation of its own. */
  pair?: LivePair | null;
}

export interface TelegramState extends ThreadState {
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
  /** One conversation and task per Telegram thread, when the bot uses threads. */
  threads?: Record<string, ThreadState>;
  problem: TelegramProblem | null;
  /** False when a question about a possible payment or access grant comes without a picture of the page. */
  pictures?: boolean;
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

const EMPTY_THREAD: ThreadState = { conversationId: null, task: null, progress: null, pair: null };

/** The conversation and task of one Telegram thread, or of the chat outside threads when `threadId` is omitted. */
export function threadOf(state: TelegramState, threadId?: number): ThreadState {
  if (threadId === undefined) {
    return {
      conversationId: state.conversationId,
      task: state.task,
      progress: state.progress ?? null,
      pair: state.pair ?? null,
    };
  }
  return state.threads?.[String(threadId)] ?? EMPTY_THREAD;
}

/** Returns `state` with one thread's slice changed; empty thread entries are left out. */
export function withThread(
  state: TelegramState,
  threadId: number | undefined,
  change: (slice: ThreadState) => ThreadState,
): TelegramState {
  const next = change(threadOf(state, threadId));
  if (threadId === undefined) return { ...state, ...next };
  const key = String(threadId);
  const threads = { ...state.threads };
  if (!next.conversationId && !next.task && !next.progress && !next.pair) delete threads[key];
  else threads[key] = next;
  const rest = { ...state };
  if (Object.keys(threads).length) rest.threads = threads;
  else delete rest.threads;
  return rest;
}

/** The settings page's requests to the worker, answered with a `TelegramReply`. */
export const TELEGRAM_REQUEST = 'na.telegram';

export type TelegramRequest =
  | { op: 'connect'; token: string }
  | { op: 'new-code' }
  | { op: 'retry' }
  | { op: 'disconnect' }
  | { op: 'pictures'; on: boolean }
  /** Shows a QR code, looks whether it was scanned, connects the account that did, or gives it up. */
  | { op: 'qr-start' | 'qr-poll' | 'qr-confirm' | 'qr-cancel' };

export type TelegramReply =
  { ok: true; qr?: QrView } | { ok: false; error: 'token' | 'network' | 'service' | 'failed' };
