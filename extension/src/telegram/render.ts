// What the owner reads in Telegram: a run's end, a card that waits, and long texts in parts. The texts go out without
// a parse mode, so nothing in them is markup.
import { failedTarget, failureReason, notDoneLabel } from '@src/ui/failed-step';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import type { DisplayEntry, OpenPrompt, ToolRow } from '@src/ui/protocol';
import type { RunStatus } from '@src/store/types';
import type { Button } from './bot-api';
import { fromMarkdown } from './markdown';
import type { Formatted } from './markdown';

/** Telegram takes 4096 characters in a message. */
const MAX_MESSAGE = 4096;

/**
 * Splits a long text at a line break, else a space, else anywhere but inside a character. What is marked across a
 * split is marked in both parts.
 */
export function splitMessage(message: string | Formatted, max = MAX_MESSAGE): Formatted[] {
  const { text, entities } = typeof message === 'string' ? { text: message, entities: [] } : message;
  const parts: Formatted[] = [];
  const skipSpace = (at: number) => at + (text.slice(at).length - text.slice(at).trimStart().length);
  const last = text.trimEnd().length;
  for (let start = skipSpace(0); start < last;) {
    let end = last;
    if (last - start > max) {
      // A break in the first half would leave a needlessly short part.
      const breakAt = (mark: string) => {
        const at = text.lastIndexOf(mark, start + max);
        return at > start + max / 2 ? at : -1;
      };
      end = breakAt('\n');
      if (end < 0) end = breakAt(' ');
      if (end < 0) end = start + (/[\uD800-\uDBFF]/.test(text[start + max - 1]) ? max - 1 : max);
    }
    const part = text.slice(start, end).trimEnd();
    parts.push({
      text: part,
      entities: entities.flatMap(e => {
        const from = Math.max(e.offset, start);
        const to = Math.min(e.offset + e.length, start + part.length);
        return to > from ? [{ ...e, offset: from - start, length: to - from }] : [];
      }),
    });
    start = skipSpace(end);
  }
  return parts;
}

const ENDED: ReadonlySet<RunStatus> = new Set(['done', 'failed', 'stopped', 'capped', 'interrupted']);

/** Whether the run is over, or waits for a message to go on. */
export const hasEnded = (status: RunStatus): boolean => ENDED.has(status);

/** Whether an assistant entry is a mid-run step with non-`done` tool calls, sent as soon as its turn finishes. */
export const isMidStep = (entry: Extract<DisplayEntry, { kind: 'assistant' }>): boolean =>
  entry.tools.length > 0 && !entry.tools.some(t => t.tool === 'done');

/**
 * The agent's final answer to the last message (plain-text turns, a `done` turn's text, and `done`'s summary). Earlier
 * tool-calling turns are delivered as they finish.
 */
export function answerOf(entries: DisplayEntry[]): string {
  const asked = entries.findLastIndex(e => e.kind === 'user');
  const finals = entries
    .slice(asked + 1)
    .filter(
      (e): e is Extract<DisplayEntry, { kind: 'assistant' }> =>
        e.kind === 'assistant' && !!e.text.trim() && !isMidStep(e),
    );
  const parts: string[] = [];
  for (const reply of finals) {
    const text = reply.text.trim();
    if (!parts.includes(text)) parts.push(text);
  }
  return parts.join('\n\n');
}

/** Whether a task message asks for a screenshot in words rather than with `/shot`. */
export const asksForScreenshot = (text: string): boolean =>
  /截.{0,2}[屏图圖]|擷圖|擷取.{0,4}畫面|\bscreen\s*shot\b/i.test(text);

/** The message that ends a task: the agent's answer, with a line before it when the run did not finish. */
export function resultText(
  status: RunStatus,
  reason: string | undefined,
  answer: string,
  shot = false,
): string | Formatted {
  if (status === 'stopped') return t('telegram.stopped');
  if (status === 'interrupted') return t('telegram.interrupted');
  const { text, entities } = fromMarkdown(answer);
  const after = shot ? `\n\n${t('telegram.shot.aiOnly')}` : '';
  if (status === 'done') return text ? { text: text + after, entities } : t('telegram.done') + after;
  const line = status === 'capped' ? t('telegram.capped') : t('telegram.failed');
  if (!text) return [line, reason].filter(Boolean).join('\n\n') + after;
  const before = `${line}\n\n`;
  return { text: before + text + after, entities: entities.map(e => ({ ...e, offset: e.offset + before.length })) };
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

const STEPS: Record<string, MessageKey> = {
  snapshot: 'act.snapshot',
  find: 'act.find',
  read: 'act.read',
  screenshot: 'act.screenshot',
  wait: 'act.wait',
  click: 'act.click',
  set: 'act.set',
  type: 'act.type',
  press: 'act.press',
  hover: 'act.hover',
  scroll: 'act.scroll',
  handle_dialog: 'act.dialog',
  ask_user: 'act.ask',
  upload: 'act.upload',
  read_attachment: 'act.readAttachment',
  save_file: 'act.saveFile',
};

/** An address as the owner sees it: only its host, since the rest can hold private data. */
export function hostOf(url: unknown): string {
  try {
    return new URL(String(url)).host;
  } catch {
    return '';
  }
}

/** A finished step in one line, in the side panel's words but without typed values, or null when it says nothing. */
export function stepLine(row: ToolRow): string | null {
  if (row.tool === 'done' || (row.status !== 'done' && row.status !== 'failed')) return null;
  const args = (row.args ?? {}) as Record<string, unknown>;
  const receipt = (row.result as { receipt?: { target?: string } } | undefined)?.receipt;
  // The receipt's target without its ref. A step that failed has none, but the call may name what it was after.
  const target = plain(
    receipt?.target?.replace(/^\[[^\]]*\]\s*/, '') ??
      (failedTarget(row).replace(/^\[[^\]]*\]\s*/, '') || (args.target as { name?: string } | undefined)?.name),
    80,
  );
  const tab = plain(args.tabId, 20);
  let text: string;
  if (row.tool === 'navigate') text = t('act.navigate', { url: hostOf(args.url) || plain(args.action, 20) });
  else if (row.tool === 'tabs')
    text =
      args.action === 'open'
        ? t('act.tabOpen', { url: hostOf(args.url) })
        : args.action === 'close'
          ? t('act.tabClose', { tab })
          : args.action === 'select'
            ? t('act.tabSelect', { tab })
            : t('act.tabList');
  else if (row.tool === 'fill_form')
    text = t(args.submit ? 'act.fillSubmit' : 'act.fill', {
      count: Array.isArray(args.fields) ? args.fields.length : 0,
    });
  else
    text = t(notDoneLabel(row) ?? STEPS[row.tool] ?? 'act.other', {
      target,
      tool: plain(row.tool, 40),
      keys: plain(args.keys, 40),
      what: plain(args.name ?? args.text ?? args.role, 80),
    });
  if (row.status === 'done') return `✓ ${text.trim()}`;
  return ['✗ ' + text.trim(), plain(failureReason(row), 80)].filter(Boolean).join(' · ');
}

/** The steps of the run that began at `startedAt`, from the stored conversation. */
export const rowsSince = (entries: DisplayEntry[], startedAt = ''): ToolRow[] =>
  entries.flatMap(e => (e.kind === 'assistant' && e.at >= startedAt ? e.tools : []));

/** The tab a step left the agent in. */
function tabOf(row: ToolRow): number | undefined {
  const result = row.result as { page?: { tabId: number }; data?: { activeTabId?: number } } | undefined;
  return row.tool === 'tabs' ? result?.data?.activeTabId : result?.page?.tabId;
}

/** The tab the agent used last, if it is among `tabs`; else the one that joined last. */
export const lastTab = (entries: DisplayEntry[], tabs: number[]): number | undefined =>
  entries
    .flatMap(e => (e.kind === 'assistant' ? e.tools : []))
    .map(tabOf)
    .findLast(tab => tab !== undefined && tabs.includes(tab)) ?? tabs.at(-1);

function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  if (h) return t('activity.hours', { h, m });
  return m ? t('activity.minutes', { m, s }) : t('activity.seconds', { s });
}

const PROGRESS: Partial<Record<RunStatus, [icon: string, key: MessageKey]>> = {
  awaiting_user: ['✋', 'activity.waiting'],
  done: ['✅', 'telegram.progress.done'],
  stopped: ['⏹', 'telegram.progress.stopped'],
  failed: ['⚠️', 'telegram.progress.failed'],
  capped: ['⚠️', 'telegram.progress.failed'],
  interrupted: ['⚠️', 'telegram.progress.interrupted'],
};

const SHOWN_STEPS = 5;

/** What a run is doing, or how it ended: one line, then its last steps. */
export function progressText(status: RunStatus, steps: string[], ms?: number): string {
  const [icon, key] = PROGRESS[status] ?? ['⏳', 'activity.working'];
  const head = [
    `${icon} ${t(key)}`,
    steps.length && t('telegram.progress.steps', { count: steps.length }),
    // After a restart the time would count the hours Chrome was closed.
    ms !== undefined && status !== 'interrupted' && duration(ms),
  ];
  const last = steps.slice(-SHOWN_STEPS);
  return [head.filter(Boolean).join(' · '), ...(last.length ? ['', ...last] : [])].join('\n');
}

/** The writes that may be allowed from the phone. Anything else, payments above all, is done at the computer. */
const WRITE_TITLES: Record<string, MessageKey> = {
  submit: 'card.write.title.submit',
  delete: 'card.write.title.delete',
  upload: 'card.write.title.upload',
};

const isWrite = (prompt: OpenPrompt): boolean =>
  prompt.kind === 'write-card' && Object.hasOwn(WRITE_TITLES, String(prompt.data.category));

/** An action that may pay or grant access, when neither the rules nor the model could tell. A certain one has no card. */
export const isUnsure = (prompt: OpenPrompt): boolean =>
  prompt.kind === 'write-card' &&
  (prompt.data.category === 'pay' || prompt.data.category === 'grant') &&
  typeof prompt.data.unsure === 'string';

/** The answers the buttons stand for. "Allow on this site" is offered only when the card allows remembering the site. */
const ANSWERS = {
  allow: { fits: isWrite, answer: 'approve' },
  always: { fits: (prompt: OpenPrompt) => isWrite(prompt) && !!prompt.data.canRemember, answer: 'approve-remember' },
  deny: { fits: isWrite, answer: 'decline' },
  go: { fits: isUnsure, answer: 'approve' },
  mine: { fits: isUnsure, answer: 'handover' },
  stop: { fits: isUnsure, answer: 'decline' },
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
  const rawSite = plain(d.site);
  const site = rawSite || t('card.noSite');
  const canRemember = !!d.canRemember;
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
      !canRemember && rawSite && t('card.siteAsks'),
    ];
    return {
      text: lines.filter(line => typeof line === 'string').join('\n'),
      buttons: [
        button('allow', 'card.allowOnce'),
        ...(canRemember ? [button('always', 'card.alwaysAllow')] : []),
        button('deny', 'card.decline'),
      ],
    };
  }
  if (isUnsure(prompt)) {
    const lines = [
      t(d.category === 'grant' ? 'card.unsure.grantTitle' : 'card.unsure.title'),
      '',
      `${plain(d.action)} ${plain(d.target)}`,
      t('card.onSite', { site }),
      d.frameHost && t('card.frameHost', { host: plain(d.frameHost) }),
      d.destinationHost && t('card.destinationHost', { host: plain(d.destinationHost) }),
      d.intent && t('card.agentPurpose', { purpose: plain(d.intent) }),
      d.unsure && t('card.unsure.why', { why: plain(d.unsure) }),
      '',
      t(d.category === 'grant' ? 'card.unsure.grantHint' : 'card.unsure.hint'),
    ];
    return {
      text: lines.filter(line => typeof line === 'string').join('\n'),
      buttons: [button('go', 'card.unsure.go'), button('mine', 'card.unsure.mine'), button('stop', 'card.unsure.stop')],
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
  handover: 'telegram.card.yours',
  continue: 'telegram.card.answered',
  cancel: 'telegram.card.skipped',
};

/** The card's message once it is closed, here or at the computer. */
export const closedCard = (text: string, outcome: string): string =>
  `${text}\n\n${t(OUTCOMES[outcome] ?? 'telegram.card.gone')}`;
