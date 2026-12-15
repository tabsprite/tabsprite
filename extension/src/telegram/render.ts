// What the owner reads in Telegram: a run's end, a card that waits, and long texts in parts. The texts go out without
// a parse mode, so nothing in them is markup.
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import type { DisplayEntry, OpenPrompt } from '@src/ui/protocol';
import type { RunStatus } from '@src/store/types';
import type { Button } from './bot-api';

/** Telegram takes 4096 characters in a message. */
const MAX_MESSAGE = 4096;

/** Splits a long text at a line break, else a space, else anywhere but inside a character. */
export function splitMessage(text: string, max = MAX_MESSAGE): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    // A break in the first half would leave a needlessly short part.
    const breakAt = (mark: string) => {
      const at = rest.lastIndexOf(mark, max);
      return at > max / 2 ? at : -1;
    };
    let end = breakAt('\n');
    if (end < 0) end = breakAt(' ');
    if (end < 0) end = /[\uD800-\uDBFF]/.test(rest[max - 1]) ? max - 1 : max;
    parts.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

const ENDED: ReadonlySet<RunStatus> = new Set(['done', 'failed', 'stopped', 'capped', 'interrupted']);

/** Whether the run is over, or waits for a message to go on. */
export const hasEnded = (status: RunStatus): boolean => ENDED.has(status);

/** The agent's answer to the last message: its last words after it. */
export function answerOf(entries: DisplayEntry[]): string {
  const asked = entries.findLastIndex(e => e.kind === 'user');
  const answer = entries.slice(asked + 1).findLast(e => e.kind === 'assistant' && e.text.trim());
  return answer?.kind === 'assistant' ? answer.text.trim() : '';
}

/** The message that ends a task: the agent's answer, with a line before it when the run did not finish. */
export function resultText(status: RunStatus, reason: string | undefined, answer: string): string {
  if (status === 'done') return answer || t('telegram.done');
  if (status === 'stopped') return t('telegram.stopped');
  if (status === 'interrupted') return t('telegram.interrupted');
  const line = status === 'capped' ? t('telegram.capped') : t('telegram.failed');
  return [line, answer || reason].filter(Boolean).join('\n\n');
}

/** Page or model text in a card: one line without control, invisible or direction characters, cut at `max`. */
export function plain(text: unknown, max = 500): string {
  const line = String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > max ? `${line.slice(0, max).toWellFormed()}…` : line;
}

/** The writes that may be allowed from the phone. Anything else, payments above all, is done at the computer. */
const WRITE_TITLES: Record<string, MessageKey> = {
  submit: 'card.write.title.submit',
  delete: 'card.write.title.delete',
  upload: 'card.write.title.upload',
};

const isWrite = (prompt: OpenPrompt): boolean =>
  prompt.kind === 'write-card' && Object.hasOwn(WRITE_TITLES, String(prompt.data.category));

/** The answers the buttons stand for. There is none that allows a site for good. */
const ANSWERS = {
  allow: { fits: isWrite, answer: 'approve' },
  deny: { fits: isWrite, answer: 'decline' },
  skip: { fits: (prompt: OpenPrompt) => prompt.kind === 'ask-input', answer: { outcome: 'cancel' } },
} as const;

export type Action = keyof typeof ANSWERS;

/** What a press on a button means for a card, or undefined when the card has no such button. */
export const answerFor = (action: Action, prompt: OpenPrompt): unknown =>
  ANSWERS[action].fits(prompt) ? ANSWERS[action].answer : undefined;

/** Reads a button's data back. */
export function readButton(data: string | undefined): { action: Action; promptId: string } | null {
  const match = /^(\w+):([\w-]+)$/.exec(data ?? '');
  return match && Object.hasOwn(ANSWERS, match[1]) ? { action: match[1] as Action, promptId: match[2] } : null;
}

export interface CardMessage {
  text: string;
  buttons: Button[];
}

/**
 * A card that waits for the user. A write says everything the side panel's card says, since the user decides by it; a
 * question is answered with a message. The other cards are answered at the computer and only say so.
 */
export function cardMessage(prompt: OpenPrompt): CardMessage {
  const d = prompt.data;
  const site = plain(d.site) || t('card.noSite');
  const button = (action: Action, key: MessageKey): Button => ({ text: t(key), data: `${action}:${prompt.id}` });
  if (isWrite(prompt)) {
    const lines = [
      t(WRITE_TITLES[String(d.category)]),
      '',
      `${plain(d.action)} ${plain(d.target)}`,
      t('card.onSite', { site }),
      d.frameHost && t('card.frameHost', { host: plain(d.frameHost) }),
      d.destinationHost && t('card.destinationHost', { host: plain(d.destinationHost) }),
      d.intent && t('card.agentPurpose', { purpose: plain(d.intent) }),
      t('card.reason', { reason: plain(d.reason) }),
    ];
    return {
      text: lines.filter(line => typeof line === 'string').join('\n'),
      buttons: [button('allow', 'card.allowOnce'), button('deny', 'card.decline')],
    };
  }
  if (prompt.kind === 'ask-input') {
    return {
      text: [plain(d.message, 3000), t('telegram.card.answer'), t('card.input.noSecrets')].join('\n\n'),
      buttons: [button('skip', 'card.input.skip')],
    };
  }
  const text =
    prompt.kind === 'write-card'
      ? t('telegram.prompt.write', { site })
      : prompt.kind === 'save-file'
        ? t('telegram.prompt.file')
        : prompt.kind === 'confirm'
          ? t('telegram.prompt.confirm')
          : t('telegram.prompt.step');
  return { text, buttons: [] };
}

const OUTCOMES: Record<string, MessageKey> = {
  approve: 'telegram.card.allowed',
  'approve-remember': 'telegram.card.allowed',
  decline: 'telegram.card.denied',
  continue: 'telegram.card.answered',
  cancel: 'telegram.card.skipped',
};

/** The card's message once it is closed, here or at the computer. */
export const closedCard = (text: string, outcome: string): string =>
  `${text}\n\n${t(OUTCOMES[outcome] ?? 'telegram.card.gone')}`;
