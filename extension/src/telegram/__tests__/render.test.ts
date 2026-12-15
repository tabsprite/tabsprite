import { describe, expect, it } from 'vitest';
import type { DisplayEntry, OpenPrompt } from '@src/ui/protocol';
import { answerOf, promptText, resultText, splitMessage } from '../render';

const user = (text: string): DisplayEntry => ({ kind: 'user', id: text, text, at: '' });
const agent = (text: string): DisplayEntry => ({ kind: 'assistant', id: text, text, at: '', tools: [] });

describe('splitMessage', () => {
  it('keeps a short text whole and sends nothing for an empty one', () => {
    expect(splitMessage('hello')).toEqual(['hello']);
    expect(splitMessage('  ')).toEqual([]);
  });

  it('splits at a line break, else a space, else anywhere', () => {
    expect(splitMessage('aaaa bb\ncccc', 10)).toEqual(['aaaa bb', 'cccc']);
    expect(splitMessage('aaaa bbb cccc', 10)).toEqual(['aaaa bbb', 'cccc']);
    expect(splitMessage('a'.repeat(25), 10).map(p => p.length)).toEqual([10, 10, 5]);
  });

  it('never cuts a character in two, and loses nothing', () => {
    const text = `a${'😀'.repeat(5000)}`;
    const parts = splitMessage(text);
    expect(parts.every(p => p.length <= 4096 && p.isWellFormed())).toBe(true);
    expect(parts.join('')).toBe(text);
  });
});

describe('the result', () => {
  it("is the agent's last words after the last message", () => {
    expect(answerOf([user('1'), agent('old'), user('2'), agent('looking'), agent('new'), agent('')])).toBe('new');
    expect(answerOf([user('1'), agent('old'), user('2')])).toBe('');
  });

  it('says when a run did not finish, with the answer or else the reason', () => {
    expect(resultText('done', undefined, 'It costs 5.')).toBe('It costs 5.');
    expect(resultText('done', undefined, '')).toBe('Done.');
    expect(resultText('failed', 'No model.', '')).toBe('The task did not finish.\n\nNo model.');
    expect(resultText('capped', 'limit', 'Half done')).toMatch(/step limit[^]*Half done$/);
    expect(resultText('stopped', undefined, 'x')).toBe('Stopped.');
  });

  it('sends every card to the computer', () => {
    const kinds: OpenPrompt['kind'][] = ['write-card', 'handover', 'ask-takeover', 'ask-input', 'save-file', 'confirm'];
    for (const kind of kinds)
      expect(promptText({ id: 'p', kind, conversationId: 'c', data: {}, openedAt: '' })).toContain('at the computer');
  });
});
