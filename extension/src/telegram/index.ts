// The Telegram remote control, as the worker starts it. Listeners are registered synchronously; everything else waits
// for the stored state.
import { providersStorage, settingsStorage } from '@src/store/settings';
import type { RunManager } from '@src/extension/run-manager';
import { setLanguage, t } from '@src/ui/i18n';
import {
  TelegramError,
  answerPress,
  editMessage,
  getMe,
  isToken,
  redact,
  sendMessage,
  sendPhoto,
  setBotPhoto,
} from './bot-api';
import type { Keyboard } from './bot-api';
import { Bridge } from './bridge';
import { claimed, dropQr, pollQr, startQr } from './pairing';
import { ALARM, Poller } from './poller';
import type { Formatted } from './markdown';
import { splitMessage } from './render';
import { TELEGRAM_REQUEST, newPairing, replaceState, telegramStorage, updateState } from './store';
import type { TelegramReply, TelegramRequest, TelegramState } from './store';

let outbox: Promise<unknown> = Promise.resolve();

/** What goes to the owner, one after another, so a long text's parts stay together. Null when it did not arrive. */
function deliver<T>(send: (token: string, owner: number) => Promise<T>): Promise<T | null> {
  const sent = outbox.then(async () => {
    const state = await telegramStorage.get();
    if (!state?.owner) return null;
    try {
      return await send(state.token, state.owner.id);
    } catch (error) {
      console.warn('[telegram] a message was not delivered:', redact(String(error), state.token));
      return null;
    }
  });
  outbox = sent;
  return sent;
}

/** Sends a text, in parts when it is long; the buttons go under the last one. */
const say = (text: string | Formatted, buttons?: Keyboard, threadId?: number): Promise<number | null> =>
  deliver(async (token, owner) => {
    const parts = splitMessage(text);
    let messageId = 0;
    for (const [i, part] of parts.entries())
      messageId = (await sendMessage(token, owner, part, i === parts.length - 1 ? buttons : [], undefined, threadId))
        .message_id;
    return messageId;
  });

/** An empty tab behind the user's own. */
async function openTab(): Promise<number> {
  const page = { url: 'about:blank' };
  // Chrome can run without a window, on a Mac above all.
  if (!(await chrome.windows.getAll({ windowTypes: ['normal'] })).length) {
    const window = await chrome.windows.create({ ...page, focused: false });
    return window!.tabs![0].id!;
  }
  return (await chrome.tabs.create({ ...page, active: false })).id!;
}

/** Gives a bot made with the QR code our logo: Telegram creates it without a picture. It works without one too. */
async function addLogo(token: string): Promise<void> {
  try {
    const logo = await fetch(chrome.runtime.getURL('telegram-avatar.jpg'));
    await setBotPhoto(token, await logo.blob());
  } catch (error) {
    console.warn('[telegram] the bot has no logo:', redact(String(error), token));
  }
}

const applyLanguage = async () => setLanguage((await settingsStorage.get()).uiLanguage);

export function startTelegram(manager: RunManager): void {
  const bridge = new Bridge(manager, {
    say,
    openTab,
    edit: async (messageId, text, buttons) => {
      await deliver((token, owner) => editMessage(token, owner, messageId, text, undefined, buttons));
    },
    models: async () => {
      const [providers, settings] = await Promise.all([providersStorage.get(), settingsStorage.get()]);
      return { providers, settings };
    },
    setDefaultModel: async pair => {
      await settingsStorage.set(s => ({ ...s, defaultModel: pair.model, reasoning: pair.reasoning }));
    },
    photo: async (image, caption, threadId) =>
      (await deliver(async (token, owner) => {
        await sendPhoto(token, owner, image, caption, undefined, threadId);
        return true;
      })) ?? false,
    pictures: async () => (await telegramStorage.get())?.pictures !== false,
    answerPress: async (pressId, note) => {
      const state = await telegramStorage.get();
      // Telegram refuses a late one, such as a press made while Chrome was closed; nothing is lost by it.
      if (state) await answerPress(state.token, pressId, note).catch(() => undefined);
    },
    update: async change => {
      const state = await telegramStorage.get();
      if (state) await updateState(state.token, change);
    },
  });
  const poller = new Poller({
    handle: async (update, state) => {
      await applyLanguage();
      try {
        await bridge.handle(update, state);
      } catch (error) {
        const from = update.callback_query?.from ?? update.message?.from;
        const threadId =
          state.owner && from?.id === state.owner.id
            ? (update.callback_query?.message ?? update.message)?.message_thread_id
            : undefined;
        void say(t('telegram.error'), undefined, threadId);
        throw error;
      }
    },
    busy: () => bridge.busy,
    stopped: problem => {
      if (problem === 'conflict') void applyLanguage().then(() => say(t('telegram.conflict')));
    },
  });

  // A message that was being worked on when the worker stopped is picked up before new ones are read.
  const ready = (async () => {
    const state = await telegramStorage.get();
    if (!state) return;
    await applyLanguage();
    await bridge.recover(state);
    if (state.problem) return;
    if (!(await chrome.alarms.get(ALARM))) await poller.start();
    // A task goes on: its owner may want to stop it or answer, so this does not wait for the alarm.
    else if (bridge.busy) poller.tick();
  })().catch(error => console.error('[telegram] start failed', error));

  /** Starts with a bot. Without an owner, the first one to send the pairing code becomes it. */
  const connect = async (
    token: string,
    owner: TelegramState['owner'],
    before: TelegramState | null,
  ): Promise<TelegramReply> => {
    if (!isToken(token)) return { ok: false, error: 'token' };
    let bot;
    try {
      bot = await getMe(token);
    } catch (error) {
      const known = error instanceof TelegramError && (error.code === 401 || error.code === 404);
      return { ok: false, error: known ? 'token' : 'network' };
    }
    if (before) await bridge.close(before);
    await replaceState({
      token,
      bot: { id: bot.id, username: bot.username ?? '' },
      owner,
      pairing: owner ? null : newPairing(),
      offset: 0,
      updatedAt: Date.now(),
      recent: [],
      conversationId: null,
      task: null,
      problem: null,
    });
    await poller.start();
    return { ok: true };
  };

  const request = async (command: TelegramRequest): Promise<TelegramReply> => {
    await ready;
    const state = await telegramStorage.get();
    switch (command.op) {
      case 'connect':
        return connect(command.token.trim(), null, state);
      case 'qr-start':
        try {
          return { ok: true, qr: await startQr() };
        } catch (error) {
          console.warn('[telegram] no QR code:', error);
          return { ok: false, error: 'service' };
        }
      case 'qr-poll':
        return { ok: true, qr: await pollQr() };
      case 'qr-cancel':
        await dropQr();
        return { ok: true };
      case 'qr-confirm': {
        const claim = await claimed();
        if (!claim) return { ok: false, error: 'failed' };
        const reply = await connect(claim.token, { id: claim.owner.id, name: claim.owner.name }, state);
        if (!reply.ok) return reply;
        await dropQr();
        await applyLanguage();
        // It arrives only if Telegram lets a new bot write first. Otherwise the owner presses Start.
        void say(t('telegram.paired'));
        void addLogo(claim.token);
        return reply;
      }
      case 'new-code':
        if (!state || state.owner) return { ok: false, error: 'failed' };
        await updateState(state.token, s => ({ ...s, pairing: newPairing() }));
        await poller.start();
        return { ok: true };
      case 'pictures':
        if (!state) return { ok: false, error: 'failed' };
        await updateState(state.token, s => ({ ...s, pictures: command.on }));
        return { ok: true };
      case 'retry':
        if (!state) return { ok: false, error: 'failed' };
        await updateState(state.token, s => ({ ...s, problem: null }));
        await poller.start();
        return { ok: true };
      case 'disconnect':
        // The state goes first: nothing that arrives from here on is obeyed.
        await replaceState(null);
        if (state) await bridge.close(state);
        await poller.stop();
        return { ok: true };
    }
  };

  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM) void ready.then(() => poller.tick());
  });
  const ownPages = chrome.runtime.getURL('/');
  chrome.runtime.onMessage.addListener((message: unknown, sender, reply) => {
    const m = message as { type?: string };
    if (m?.type !== TELEGRAM_REQUEST) return;
    // Only the extension's own pages: content scripts have its ID too, but a web page's address.
    if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(ownPages)) return;
    request((message as { request: TelegramRequest }).request).then(reply, error => {
      console.error('[telegram] request failed', redact(String(error)));
      reply({ ok: false, error: 'failed' });
    });
    return true;
  });
}
