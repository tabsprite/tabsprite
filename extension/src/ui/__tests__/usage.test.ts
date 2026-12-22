import { expect, it } from 'vitest';
import type { DisplayEntry } from '../protocol';
import { contextTokens, totalUsage } from '../usage';

const reply = (input: number, output: number, reasoning?: number): DisplayEntry => ({
  kind: 'assistant',
  id: `${input}`,
  text: '',
  at: '',
  tools: [],
  usage: { input, output, cacheRead: 5, cacheWrite: 0, reasoning },
});
const notice = (text: string): DisplayEntry => ({ kind: 'notice', id: text, text, tone: 'info', at: '' });

it('takes the context from the latest reply that has counts, without its reasoning', () => {
  expect(contextTokens([])).toBeUndefined();
  const silent: DisplayEntry = { kind: 'assistant', id: 'x', text: '', at: '', tools: [] };
  expect(contextTokens([reply(1000, 50), reply(2000, 300, 200), silent, notice('Something else')])).toBe(2100);
});

it('takes the size a compaction left until the next reply', () => {
  const compacted = notice('Earlier steps were compacted: 120k → 31k tokens');
  expect(contextTokens([reply(120_000, 50), compacted])).toBe(31_000);
  expect(contextTokens([reply(120_000, 50), compacted, reply(32_000, 10)])).toBe(32_010);
});

it('adds up the replies', () => {
  expect(totalUsage([reply(1000, 50), notice('x'), reply(2000, 300)])).toMatchObject({
    input: 3000,
    output: 350,
    cacheRead: 10,
  });
});
