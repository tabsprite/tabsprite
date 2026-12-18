// Shared by the Telegram tests: a stored state, messages, and chrome.storage in memory. The token is made up.
import type { TelegramUpdate } from '../bot-api';
import type { TelegramState } from '../store';

export const TOKEN = `123456:${'A'.repeat(35)}`;
export const OWNER = 42;

export const stateWith = (change: Partial<TelegramState> = {}): TelegramState => ({
  token: TOKEN,
  bot: { id: 123456, username: 'my_bot' },
  owner: { id: OWNER, name: 'Sam' },
  pairing: null,
  offset: 0,
  updatedAt: Date.now(),
  recent: [],
  conversationId: null,
  task: null,
  problem: null,
  ...change,
});

interface MessageOptions {
  from?: number;
  /** The private chat with the sender, unless given. */
  chat?: number;
  type?: string;
  id?: number;
  thread?: number;
  bot?: boolean;
}

export const message = (
  text: string | undefined,
  { from = OWNER, chat, type = 'private', id = 1, thread, bot = false }: MessageOptions = {},
): TelegramUpdate => ({
  update_id: id,
  message: {
    message_id: id,
    ...(thread === undefined ? {} : { message_thread_id: thread }),
    from: { id: from, is_bot: bot, first_name: 'Sam', last_name: 'Lee' },
    chat: { id: chat ?? from, type },
    ...(text === undefined ? {} : { text }),
  },
});

/** A press on a button under the bot's message `messageId`. */
export const press = (
  data: string,
  {
    from = OWNER,
    chat,
    messageId = 1,
    thread,
  }: { from?: number; chat?: number; messageId?: number; thread?: number } = {},
): TelegramUpdate => ({
  update_id: 1,
  callback_query: {
    id: 'press',
    from: { id: from, is_bot: false, first_name: 'Sam' },
    message: {
      message_id: messageId,
      ...(thread === undefined ? {} : { message_thread_id: thread }),
      from: { id: 123456, is_bot: true, first_name: 'Bot' },
      chat: { id: chat ?? from, type: 'private' },
      text: 'old card',
    },
    data,
  },
});

export function fakeStorage(stored: Record<string, unknown> = {}) {
  return {
    stored,
    chrome: {
      storage: {
        local: {
          get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in stored).map(k => [k, stored[k]])),
          set: async (items: Record<string, unknown>) => void Object.assign(stored, structuredClone(items)),
          onChanged: { addListener: () => undefined },
        },
      },
    },
  };
}
