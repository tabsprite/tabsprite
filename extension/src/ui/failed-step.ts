// A step that failed, in words: what it was after and why it failed. The side panel and Telegram share it.
import type { MessageKey } from './i18n';
import { t } from './i18n';
import type { ToolRow } from './protocol';

interface StepError {
  code: string;
  message?: string;
  delivered?: boolean | 'unknown';
  details?: { target?: unknown };
}

const errorOf = (row: ToolRow) => (row.result as { error?: StepError } | undefined)?.error;

/** The labels of actions that never reached the page: "Clicked" would be untrue. */
const NOT_DONE: Record<string, MessageKey> = {
  click: 'act.notClicked',
  set: 'act.notSet',
  type: 'act.notTyped',
  press: 'act.notPressed',
  hover: 'act.notHovered',
  upload: 'act.notUploaded',
};

const REASONS: Record<string, MessageKey> = {
  USER_STEP: 'act.why.yours',
  USER_DECLINED: 'act.why.declined',
  CONFIRMATION_TIMEOUT: 'act.why.noAnswer',
  PAGE_NOT_SUPPORTED: 'act.why.page',
  URL_NOT_ALLOWED: 'act.why.address',
  NAVIGATION_FAILED: 'act.why.load',
  DISABLED: 'act.why.disabled',
  NO_MATCH: 'act.why.notFound',
  NOT_VISIBLE: 'act.why.hidden',
  OBSCURED: 'act.why.covered',
  MODAL_PENDING: 'act.why.dialog',
  TIMEOUT: 'act.why.timeout',
  REF_UNKNOWN: 'act.why.changed',
  REF_NOT_PRESENTED: 'act.why.changed',
  STALE_DOCUMENT: 'act.why.changed',
  NODE_DETACHED: 'act.why.changed',
  TARGET_CHANGED: 'act.why.changed',
  INTERCEPTED: 'act.why.changed',
};

/** Errors whose message names the target before any other quoted text. */
const NAMES_TARGET = ['DISABLED', 'NOT_EDITABLE', 'NOT_VISIBLE', 'NOT_STABLE', 'OBSCURED', 'USER_DECLINED'];

/** What a failed step was after ("button «Keys»"), or '' when the error does not say. A failed step has no receipt. */
export function failedTarget(row: ToolRow): string {
  const error = errorOf(row);
  if (typeof error?.details?.target === 'string') return error.details.target;
  return (NAMES_TARGET.includes(error?.code ?? '') && /\w+ «[^»]*»/.exec(error?.message ?? '')?.[0]) || '';
}

/** The label of an action that failed before anything reached the page, or undefined for any other step. */
export const notDoneLabel = (row: ToolRow): MessageKey | undefined =>
  row.status === 'failed' && errorOf(row)?.delivered === false ? NOT_DONE[row.tool] : undefined;

/** Why a step failed. A code without words of its own is shown as it is. */
export function failureReason(row: ToolRow): string | undefined {
  const code = errorOf(row)?.code;
  return code && (Object.hasOwn(REASONS, code) ? t(REASONS[code]) : code);
}
