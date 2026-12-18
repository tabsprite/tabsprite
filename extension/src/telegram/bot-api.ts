// The Telegram Bot API client (https://core.telegram.org/bots/api), used in the worker.
// The bot token is part of every address, so it is taken out of every error before anyone sees it.

import type { Entity, Formatted } from './markdown';

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
  text?: string;
}

/** A press on a button under one of the bot's messages. */
export interface TelegramPress {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramPress;
}

/** A button under a message; `data` comes back when it is pressed, 64 bytes at most. */
export interface Button {
  text: string;
  data: string;
}

/** One row of buttons, or several rows stacked under a message. */
export type Keyboard = Button[] | Button[][];

export class TelegramError extends Error {
  constructor(
    /** Telegram's error code; 0 when there was no answer from it. */
    readonly code: number,
    message: string,
    /** Seconds to wait, with a 429. */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'TelegramError';
  }
}

/** Takes the token out of a text, and anything else that looks like one. */
export function redact(text: string, token = ''): string {
  return (token ? text.replaceAll(token, '<token>') : text).replace(/\d+:[A-Za-z0-9_-]{30,}/g, '<token>');
}

/** Whether a text has the form of a bot token. */
export const isToken = (text: string): boolean => /^\d+:[A-Za-z0-9_-]{30,}$/.test(text);

/** The bot a token belongs to: its ID is the part before the colon. */
export const botIdOf = (token: string): number => Number(token.split(':')[0]);

export async function call<T>(
  token: string,
  method: string,
  params: Record<string, unknown> | FormData = {},
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<T> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 15_000);
  let body: {
    ok: boolean;
    result?: T;
    description?: string;
    error_code?: number;
    parameters?: { retry_after?: number };
  };
  let status = 0;
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      // The browser writes the header of a form itself, since it picks the boundary.
      ...(params instanceof FormData
        ? { body: params }
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) }),
      credentials: 'omit',
      signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
    });
    status = response.status;
    body = await response.json();
  } catch (error) {
    throw new TelegramError(0, redact(`${method}: ${(error as Error)?.message ?? error}`, token));
  }
  if (body.ok) return body.result as T;
  throw new TelegramError(
    body.error_code ?? status,
    redact(`${method}: ${body.description ?? `HTTP ${status}`}`, token),
    body.parameters?.retry_after,
  );
}

export const getMe = (token: string) => call<TelegramUser>(token, 'getMe');

/** New messages from `offset` on; waits up to `timeout` seconds for one. */
export function getUpdates(
  token: string,
  offset: number,
  timeout: number,
  signal?: AbortSignal,
): Promise<TelegramUpdate[]> {
  return call(
    token,
    'getUpdates',
    { ...(offset ? { offset } : {}), timeout, allowed_updates: ['message', 'callback_query'] },
    { signal, timeoutMs: (timeout + 15) * 1000 },
  );
}

export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const ATTEMPTS = 4;

/** Waits as long as a 429 says, and tries again when Telegram could not be reached. */
async function persist<T>(send: () => Promise<T>, wait: typeof sleep): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      const { code, retryAfter } = error as TelegramError;
      if (attempt >= ATTEMPTS || !(code === 429 || code === 0 || code >= 500)) throw error;
      await wait(code === 429 ? (retryAfter ?? 5) * 1000 : attempt * 2_000);
    }
  }
}

/**
 * The parts every text has: no parse mode, so page and model text cannot turn into markup, and no link preview, since
 * Telegram would fetch the address.
 */
const plainText = (text: string) => ({ text, link_preview_options: { is_disabled: true } });

function markup(buttons: Keyboard) {
  const rows = !buttons.length ? [] : Array.isArray(buttons[0]) ? (buttons as Button[][]) : [buttons as Button[]];
  return rows.length
    ? { reply_markup: { inline_keyboard: rows.map(row => row.map(b => ({ text: b.text, callback_data: b.data }))) } }
    : {};
}

/**
 * Sends one message, with buttons under it if given. One whose formatting Telegram refuses is sent without it, and one
 * whose thread was deleted goes to the main chat: the owner waits for what it says.
 */
export async function sendMessage(
  token: string,
  chatId: number,
  message: string | Formatted,
  buttons: Keyboard = [],
  wait = sleep,
  threadId?: number,
): Promise<TelegramMessage> {
  const keyboard = markup(buttons);
  const { text, entities } = typeof message === 'string' ? { text: message, entities: [] } : message;
  const send = (extra: { entities?: Entity[]; message_thread_id?: number }): Promise<TelegramMessage> =>
    persist(() => call(token, 'sendMessage', { chat_id: chatId, ...plainText(text), ...extra, ...keyboard }), wait);
  const thread = threadId !== undefined ? { message_thread_id: threadId } : {};
  try {
    return await send({ ...thread, ...(entities.length ? { entities } : {}) });
  } catch (error) {
    if ((error as TelegramError).code !== 400) throw error;
    if (threadId !== undefined && /thread/i.test((error as Error).message))
      return sendMessage(token, chatId, message, buttons, wait);
    if (!entities.length) throw error;
    return send(thread);
  }
}

/** Sends a picture with a plain caption, 1024 characters at most. */
export async function sendPhoto(
  token: string,
  chatId: number,
  photo: Blob,
  caption: string,
  wait = sleep,
  threadId?: number,
): Promise<void> {
  const send = (inThread?: number) => {
    const form = new FormData();
    form.set('chat_id', String(chatId));
    if (inThread !== undefined) form.set('message_thread_id', String(inThread));
    form.set('caption', caption);
    form.set('photo', photo, 'screenshot.jpg');
    return persist(() => call(token, 'sendPhoto', form, { timeoutMs: 60_000 }), wait);
  };
  await send(threadId).catch(error => {
    if (threadId === undefined || (error as TelegramError).code !== 400 || !/thread/i.test((error as Error).message))
      throw error;
    return send();
  });
}

/** Gives the bot a profile photo, which must be a JPEG. */
export async function setBotPhoto(token: string, photo: Blob, wait = sleep): Promise<void> {
  const form = new FormData();
  form.set('photo', JSON.stringify({ type: 'static', photo: 'attach://avatar' }));
  form.set('avatar', photo, 'avatar.jpg');
  await persist(() => call(token, 'setMyProfilePhoto', form, { timeoutMs: 60_000 }), wait);
}

/** Replaces a message's text, and replaces or clears its buttons. */
export async function editMessage(
  token: string,
  chatId: number,
  messageId: number,
  text: string,
  wait = sleep,
  buttons: Keyboard = [],
): Promise<void> {
  await persist(
    () =>
      call(token, 'editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        ...plainText(text),
        ...markup(buttons),
      }),
    wait,
  );
}

/** Ends the progress bar on a pressed button, with a short note if given. */
export async function answerPress(token: string, pressId: string, text?: string): Promise<void> {
  await call(token, 'answerCallbackQuery', { callback_query_id: pressId, ...(text ? { text } : {}) });
}
