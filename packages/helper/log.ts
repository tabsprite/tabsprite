// A local trail for finding where an operation failed. Step names, error types, HTTP
// statuses and field names only: never tokens, URLs, account details or raw messages.
import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

let file: string | undefined;
// Off until the helper enables it, so tests write nothing.
export function enableLog(path: string) {
  file = path;
}

export function log(step: string, detail: Record<string, unknown> = {}) {
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 256 * 1024) writeFileSync(file, '');
    appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), step, ...detail }) + '\n', { mode: 0o600 });
  } catch {
    // Diagnostics never break an operation.
  }
}

const word = (value: unknown) => (typeof value === 'string' && /^[\w.-]{1,64}$/.test(value) ? value : undefined);

export function describe(error: unknown) {
  const e = error as { name?: unknown; code?: unknown; cause?: { code?: unknown }; issues?: unknown };
  return {
    name: word(e?.name),
    code: word(e?.code),
    cause: word(e?.cause?.code),
    fields: Array.isArray(e?.issues)
      ? e.issues.map((i: { path?: unknown[]; code?: unknown }) => `${i.path?.join('.')}:${word(i.code)}`)
      : undefined,
  };
}

export { word };
