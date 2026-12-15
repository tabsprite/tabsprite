// The Telegram Bot API client (https://core.telegram.org/bots/api), used in the worker and in the offscreen document.
// The bot token is part of every address, so it is taken out of every error before anyone sees it.

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
  text?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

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
  params: Record<string, unknown> = {},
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
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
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
    { ...(offset ? { offset } : {}), timeout, allowed_updates: ['message'] },
    { signal, timeoutMs: (timeout + 15) * 1000 },
  );
}

export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const ATTEMPTS = 4;

/**
 * Sends one message as plain text, with no parse mode: page and model text cannot turn into markup. Link previews are
 * off, since Telegram would fetch the addresses in it. It waits as long as a 429 says, and tries again when Telegram
 * could not be reached.
 */
export async function sendMessage(token: string, chatId: number, text: string, wait = sleep): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await call(token, 'sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } });
      return;
    } catch (error) {
      const { code, retryAfter } = error as TelegramError;
      if (attempt >= ATTEMPTS || !(code === 429 || code === 0 || code >= 500)) throw error;
      await wait(code === 429 ? (retryAfter ?? 5) * 1000 : attempt * 2_000);
    }
  }
}
