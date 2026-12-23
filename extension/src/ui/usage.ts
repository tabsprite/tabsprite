// How full a conversation's context is and what it has used, from what the panel already shows: each reply carries the
// provider's own token counts.
import { ZERO_USAGE, addUsage } from '@src/store/types';
import type { Usage } from '@src/store/types';
import type { DisplayEntry } from './protocol';

/** The notice `compact()` in src/agent/compaction.ts leaves, with the size after it, such as `31k`. */
const COMPACTED = /^Earlier steps were compacted: \S+ → ([\d.]+)(k?) tokens/;

/**
 * About how many tokens the next request starts from: the last request and its reply, without the reasoning, which is
 * not sent again; or the size a later compaction left. Undefined before the first reply that says.
 */
export function contextTokens(entries: DisplayEntry[]): number | undefined {
  for (const entry of entries.toReversed()) {
    if (entry.kind === 'assistant' && entry.usage?.input) {
      return entry.usage.input + Math.max(0, entry.usage.output - (entry.usage.reasoning ?? 0));
    }
    const compacted = entry.kind === 'notice' && COMPACTED.exec(entry.text);
    if (compacted) return Number(compacted[1]) * (compacted[2] ? 1000 : 1);
  }
  return undefined;
}

/** The same on `agy`, which counts for itself and starts each task afresh: only a latest reply of its own says. */
export function agyContext(entries: DisplayEntry[]): number | undefined {
  const counted = entries.findLast(e => e.kind === 'assistant' && (e.context || e.usage?.input));
  return counted?.kind === 'assistant' ? counted.context : undefined;
}

export function totalUsage(entries: DisplayEntry[]): Usage {
  return entries.reduce((sum, e) => (e.kind === 'assistant' && e.usage ? addUsage(sum, e.usage) : sum), ZERO_USAGE);
}
