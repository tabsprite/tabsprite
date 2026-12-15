// What the owner reads in Telegram: a run's end, a card that waits, and long texts in parts. The texts go out without
// a parse mode, so nothing in them is markup.
import { t } from '@src/ui/i18n';
import type { DisplayEntry, OpenPrompt } from '@src/ui/protocol';
import type { RunStatus } from '@src/store/types';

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

/** A card waits for the user. It is answered at the computer, so the message only says what it is about. */
export function promptText(prompt: OpenPrompt): string {
  const site = typeof prompt.data.site === 'string' && prompt.data.site ? prompt.data.site : t('telegram.thisSite');
  if (prompt.kind === 'write-card') return t('telegram.prompt.write', { site });
  if (prompt.kind === 'ask-input')
    return t('telegram.prompt.question', { question: String(prompt.data.message ?? '') });
  if (prompt.kind === 'save-file') return t('telegram.prompt.file');
  if (prompt.kind === 'confirm') return t('telegram.prompt.confirm');
  return t('telegram.prompt.step');
}
