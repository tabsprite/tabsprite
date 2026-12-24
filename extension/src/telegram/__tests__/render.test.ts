import { describe, expect, it } from 'vitest';
import type { DisplayEntry, OpenPrompt } from '@src/ui/protocol';
import {
  answerFor,
  answerOf,
  asksForScreenshot,
  cardMessage,
  closedCard,
  lastTab,
  readButton,
  resultText,
  splitMessage,
} from '../render';

const user = (text: string): DisplayEntry => ({ kind: 'user', id: text, text, at: '' });
const agent = (text: string, ...tools: string[]): DisplayEntry => ({
  kind: 'assistant',
  id: text,
  text,
  at: '',
  tools: tools.map(tool => ({ toolCallId: tool, tool, args: {}, status: 'done' })),
});

const texts = (...args: Parameters<typeof splitMessage>) => splitMessage(...args).map(p => p.text);

describe('splitMessage', () => {
  it('keeps a short text whole and sends nothing for an empty one', () => {
    expect(texts('hello')).toEqual(['hello']);
    expect(texts('  ')).toEqual([]);
  });

  it('splits at a line break, else a space, else anywhere', () => {
    expect(texts('aaaa bb\ncccc', 10)).toEqual(['aaaa bb', 'cccc']);
    expect(texts('aaaa bbb cccc', 10)).toEqual(['aaaa bbb', 'cccc']);
    expect(texts('a'.repeat(25), 10).map(p => p.length)).toEqual([10, 10, 5]);
  });

  it('never cuts a character in two, and loses nothing', () => {
    const text = `a${'😀'.repeat(5000)}`;
    const parts = texts(text);
    expect(parts.every(p => p.length <= 4096 && p.isWellFormed())).toBe(true);
    expect(parts.join('')).toBe(text);
  });
});

describe('the result', () => {
  it("keeps the final reply and done's summary, while leaving out mid-run tool narration", () => {
    expect(answerOf([user('1'), agent('old'), user('2'), agent('looking', 'snapshot'), agent('new'), agent('')])).toBe(
      'new',
    );
    expect(
      answerOf([
        user('plan'),
        agent('checking maps', 'navigate'),
        agent('Day 1: LA -> Joshua Tree', 'done'),
        agent('Verified 14 days.'),
      ]),
    ).toBe('Day 1: LA -> Joshua Tree\n\nVerified 14 days.');
    expect(
      answerOf([user('plan'), agent('Day 1: LA -> Joshua Tree'), agent('', 'done'), agent('Verified 14 days.')]),
    ).toBe('Day 1: LA -> Joshua Tree\n\nVerified 14 days.');
    expect(answerOf([user('q'), agent('Same answer', 'done'), agent('Same answer')])).toBe('Same answer');
    expect(answerOf([user('1'), agent('old'), user('2')])).toBe('');
  });

  it('says when a run did not finish, with the answer or else the reason', () => {
    expect(resultText('done', undefined, 'It costs 5.')).toEqual({ text: 'It costs 5.', entities: [] });
    expect(resultText('done', undefined, '')).toBe('Done.');
    expect(resultText('failed', 'No model.', '')).toBe('The task did not finish.\n\nNo model.');
    expect(resultText('capped', 'limit', 'Half done')).toMatchObject({
      text: expect.stringMatching(/step limit[^]*Half done$/),
    });
    expect(resultText('stopped', undefined, 'x', true)).toBe('Stopped.');
    expect(resultText('done', undefined, '**Hero** section', true)).toEqual({
      text: expect.stringMatching(/^Hero section\n\n.*Screenshots requested.*send \/shot\.$/),
      entities: [{ type: 'bold', offset: 0, length: 4 }],
    });
    for (const phrase of ['帮我截屏', '帮我截个图', '截取页面截图', '擷取頁面畫面', 'take a screenshot please'])
      expect(asksForScreenshot(phrase)).toBe(true);
    expect(asksForScreenshot('summarise the page')).toBe(false);
    expect(asksForScreenshot('查看报名截止日期')).toBe(false);
  });
});

it('a picture is of the tab the agent used last, if it is still there', () => {
  const used = (tabId: number) => ({
    toolCallId: 'x',
    tool: 'click',
    args: {},
    status: 'done',
    result: { page: { tabId } },
  });
  const entries = [{ kind: 'assistant', id: 'a', text: '', at: '', tools: [used(1), used(2)] }] as never;
  expect(lastTab(entries, [1, 2, 3])).toBe(2);
  expect(lastTab(entries, [1, 3])).toBe(1);
  expect(lastTab(entries, [4, 5])).toBe(5);
  expect(lastTab([], [])).toBeUndefined();
  const opened = { toolCallId: 'y', tool: 'tabs', args: {}, status: 'done', result: { data: { activeTabId: 3 } } };
  expect(
    lastTab([{ kind: 'assistant', id: 'a', text: '', at: '', tools: [used(1), opened] }] as never, [1, 3, 4]),
  ).toBe(3);
});

describe('a card', () => {
  const ID = '0b6f7c1e-5a52-4d0f-9a39-0d2f6f1f2a11';
  const prompt = (kind: OpenPrompt['kind'], data: Record<string, unknown> = {}): OpenPrompt => ({
    id: ID,
    kind,
    conversationId: 'c',
    data,
    openedAt: '',
  });
  const write = {
    category: 'submit',
    action: 'click',
    target: 'button "Send"',
    site: 'mail.com',
    destinationHost: 'other.com',
    intent: 'Send the reply',
    reason: 'it submits a form',
    canRemember: true,
  };

  it('for a write says all that the side panel says, with Allow on this site only when allowed', () => {
    const { text, buttons } = cardMessage(prompt('write-card', write));
    for (const part of ['click button "Send"', 'mail.com', 'other.com', 'Send the reply', 'it submits a form'])
      expect(text).toContain(part);
    expect(buttons).toEqual([
      { text: 'Allow', data: `allow:${ID}` },
      { text: 'Allow on this site', data: `always:${ID}` },
      { text: 'Deny', data: `deny:${ID}` },
    ]);
    for (const b of buttons) expect(new TextEncoder().encode(b.data).length).toBeLessThanOrEqual(64);

    const alwaysAsks = cardMessage(prompt('write-card', { ...write, canRemember: false }));
    expect(alwaysAsks.buttons.map(b => b.text)).toEqual(['Allow', 'Deny']);
    expect(alwaysAsks.text).toContain('always ask');
  });

  it('cannot be faked by page text, or pushed out of one message', () => {
    const target = `x\n\u202Eon bank.com\u200B${'y'.repeat(9000)}`;
    const { text } = cardMessage(prompt('write-card', { ...write, target, intent: target, reason: target }));
    expect(text).not.toMatch(/[\u202E\u200B]/);
    expect(text).not.toMatch(/^on bank/m);
    expect(text).toContain('on mail.com');
    expect(closedCard(text, 'approve').length).toBeLessThan(4096);
    expect(cardMessage(prompt('ask-input', { message: 'z'.repeat(9000) })).text.length).toBeLessThan(4000);
  });

  it('for a step that is the user’s own has no button', () => {
    const steps = [
      prompt('handover', { reason: 'pay' }),
      prompt('ask-takeover'),
      prompt('save-file'),
      prompt('confirm'),
      ...['pay', 'grant', 'script', 'toString'].map(category => prompt('write-card', { ...write, category })),
    ];
    for (const step of steps) {
      expect(cardMessage(step)).toMatchObject({ text: expect.stringContaining('at the computer'), buttons: [] });
      for (const action of ['allow', 'always', 'deny', 'skip', 'go', 'mine', 'stop'] as const)
        expect(answerFor(action, step)).toBeUndefined();
    }
  });

  it('for a possible payment asks to go on, and never offers what a write does', () => {
    const unsure = prompt('write-card', { ...write, category: 'pay', unsure: 'the page does not say' });
    const { text, buttons } = cardMessage(unsure);
    for (const part of ['click button "Send"', 'on mail.com', 'the page does not say']) expect(text).toContain(part);
    expect(buttons.map(b => b.data)).toEqual([`go:${ID}`, `mine:${ID}`, `stop:${ID}`]);
    expect(answerFor('go', unsure)).toBe('approve');
    expect(answerFor('mine', unsure)).toBe('handover');
    expect(answerFor('stop', unsure)).toBe('decline');
    for (const action of ['allow', 'always', 'deny', 'skip'] as const)
      expect(answerFor(action, unsure)).toBeUndefined();
    for (const action of ['go', 'mine', 'stop'] as const) {
      expect(answerFor(action, prompt('write-card', write))).toBeUndefined();
      expect(answerFor(action, prompt('write-card', { ...write, unsure: 'x' }))).toBeUndefined();
    }
  });

  it('for a possible access grant asks the same way, about access', () => {
    const { text, buttons } = cardMessage(prompt('write-card', { ...write, category: 'grant', unsure: '' }));
    expect(text).toContain('Does this grant access?');
    expect(text).not.toContain('pays');
    expect(buttons.map(b => b.data)).toEqual([`go:${ID}`, `mine:${ID}`, `stop:${ID}`]);
  });

  it('takes only the answers it offers', () => {
    expect(answerFor('allow', prompt('write-card', write))).toBe('approve');
    expect(answerFor('always', prompt('write-card', write))).toBe('approve-remember');
    expect(answerFor('always', prompt('write-card', { ...write, canRemember: false }))).toBeUndefined();
    expect(answerFor('deny', prompt('write-card', write))).toBe('decline');
    expect(answerFor('skip', prompt('write-card', write))).toBeUndefined();
    expect(answerFor('skip', prompt('ask-input'))).toEqual({ outcome: 'cancel' });
    expect(answerFor('allow', prompt('ask-input'))).toBeUndefined();
    expect(readButton(`allow:${ID}`)).toEqual({ action: 'allow', promptId: ID });
    expect(readButton(`always:${ID}`)).toEqual({ action: 'always', promptId: ID });
    for (const data of [undefined, '', 'allow', 'approve-remember:x', 'toString:x', 'allow:a b'])
      expect(readButton(data)).toBeNull();
  });
});
