// The Telegram remote control, as the worker starts it. Listeners are registered synchronously; everything else waits
// for the stored state.
import { settingsStorage } from '@src/store/settings';
import type { RunManager } from '@src/extension/run-manager';
import { setLanguage, t } from '@src/ui/i18n';
import { TelegramError, getMe, isToken, redact, sendMessage } from './bot-api';
import { Bridge } from './bridge';
import { TELEGRAM_POLLED } from './long-poll';
import type { Polled } from './long-poll';
import { ALARM, Poller } from './poller';
import { splitMessage } from './render';
import { TELEGRAM_REQUEST, newPairing, replaceState, telegramStorage, updateState } from './store';
import type { TelegramReply, TelegramRequest } from './store';

/** The messages to the owner, one after another, so a long one's parts stay together. */
let outbox: Promise<unknown> = Promise.resolve();

function say(text: string): Promise<boolean> {
  const sent = outbox.then(async () => {
    const state = await telegramStorage.get();
    if (!state?.owner) return false;
    try {
      for (const part of splitMessage(text)) await sendMessage(state.token, state.owner.id, part);
      return true;
    } catch (error) {
      console.warn('[telegram] a message was not delivered:', redact(String(error), state.token));
      return false;
    }
  });
  outbox = sent;
  return sent;
}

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

const applyLanguage = async () => setLanguage((await settingsStorage.get()).uiLanguage);

export function startTelegram(manager: RunManager): void {
  const bridge = new Bridge(manager, {
    say,
    openTab,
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
        void say(t('telegram.error'));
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
    if (!state.problem && !(await chrome.alarms.get(ALARM))) await poller.start();
  })().catch(error => console.error('[telegram] start failed', error));

  const request = async (command: TelegramRequest): Promise<TelegramReply> => {
    await ready;
    const state = await telegramStorage.get();
    switch (command.op) {
      case 'connect': {
        const token = command.token.trim();
        if (!isToken(token)) return { ok: false, error: 'token' };
        let bot;
        try {
          bot = await getMe(token);
        } catch (error) {
          const known = error instanceof TelegramError && (error.code === 401 || error.code === 404);
          return { ok: false, error: known ? 'token' : 'network' };
        }
        if (state) await bridge.close(state);
        await replaceState({
          token,
          bot: { id: bot.id, username: bot.username ?? '' },
          owner: null,
          pairing: newPairing(),
          offset: 0,
          updatedAt: Date.now(),
          recent: [],
          conversationId: null,
          task: null,
          problem: null,
        });
        await poller.start();
        return { ok: true };
      }
      case 'new-code':
        if (!state || state.owner) return { ok: false, error: 'failed' };
        await updateState(state.token, s => ({ ...s, pairing: newPairing() }));
        await poller.start();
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
    if (m?.type !== TELEGRAM_POLLED && m?.type !== TELEGRAM_REQUEST) return;
    // Only the extension's own pages: content scripts have its ID too, but a web page's address.
    if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(ownPages)) return;
    const answer =
      m.type === TELEGRAM_POLLED
        ? ready.then(() => poller.polled(message as Polled))
        : request((message as { request: TelegramRequest }).request);
    answer.then(reply, error => {
      console.error('[telegram] request failed', redact(String(error)));
      reply(m.type === TELEGRAM_POLLED ? undefined : { ok: false, error: 'failed' });
    });
    return true;
  });
}
