import { describe, expect, it } from 'vitest';
import { fromMarkdown } from '../markdown';
import type { Entity } from '../markdown';
import { resultText, splitMessage } from '../render';

/** The marked pieces, each with what it covers. */
const marks = ({ text, entities }: { text: string; entities: Entity[] }) =>
  entities.map(({ type, offset, length, url, language }) =>
    [type, text.slice(offset, offset + length), url ?? language].filter(x => x !== undefined),
  );
const read = (markdown: string) => {
  const out = fromMarkdown(markdown);
  return [out.text, marks(out)];
};

describe('marks in a line', () => {
  it.each([
    ['a **b** c', 'a b c', [['bold', 'b']]],
    ['价格是**一百元**。', '价格是一百元。', [['bold', '一百元']]],
    [
      '*a* and _b_ and ~~c~~',
      'a and b and c',
      [
        ['italic', 'a'],
        ['italic', 'b'],
        ['strikethrough', 'c'],
      ],
    ],
    [
      '***x***',
      'x',
      [
        ['bold', 'x'],
        ['italic', 'x'],
      ],
    ],
    [
      '**a *b* c**',
      'a b c',
      [
        ['bold', 'a b c'],
        ['italic', 'b'],
      ],
    ],
    ['`**not bold**`', '**not bold**', [['code', '**not bold**']]],
    ['😀 **b**', '😀 b', [['bold', 'b']]],
  ])('%s', (markdown, text, marked) => expect(read(markdown)).toEqual([text, marked]));

  it('leaves code out of the bold around it, as Telegram asks', () => {
    expect(read('**run `x` now**')).toEqual([
      'run x now',
      [
        ['bold', 'run '],
        ['code', 'x'],
        ['bold', ' now'],
      ],
    ]);
  });

  it.each([
    'snake_case_name and 2 * 3 * 4',
    'https://a.com/_x_/b__c__d',
    '**not closed',
    '<b>html</b> & <script>',
    '5 < 6 [1] (2)',
  ])('keeps %s as it is', text => expect(read(text)).toEqual([text, []]));

  it('drops the backslash of an escape', () => expect(read('\\*a\\* 1\\. b')).toEqual(['*a* 1. b', []]));
});

describe('links', () => {
  it('say where they go unless their text does', () => {
    expect(read('[Docs](https://a.com/x)')).toEqual([
      'Docs (a.com)',
      [['text_link', 'Docs (a.com)', 'https://a.com/x']],
    ]);
    expect(read('[a.com/y](https://a.com/x)')[0]).toBe('a.com/y');
    expect(read('[paypal.com](https://evil.com/)')[0]).toBe('paypal.com (evil.com)');
    expect(read('[paypal.com](https://paypal.com@evil.com/)')[0]).toBe('paypal.com (evil.com)');
    expect(read('[W](https://en.wikipedia.org/wiki/A_(b))')[1]).toEqual([
      ['text_link', 'W (en.wikipedia.org)', 'https://en.wikipedia.org/wiki/A_(b)'],
    ]);
  });

  it('are one link with their site, also around code', () => {
    expect(read('[`x`](https://a.com/x)')).toEqual([
      'x (a.com)',
      [
        ['code', 'x'],
        ['text_link', ' (a.com)', 'https://a.com/x'],
      ],
    ]);
  });

  it('go to web and mail addresses only', () => {
    for (const href of ['javascript:alert(1)', 'tg://user?id=1', 'file:///etc/passwd', '/relative'])
      expect(read(`[x](${href})`)).toEqual(['x', []]);
    expect(read('[Sam](mailto:sam@a.com)')[0]).toBe('Sam (sam@a.com)');
    expect(read('<https://a.com/b_c_d>')).toEqual(['https://a.com/b_c_d', []]);
  });

  it('stand for pictures, which are not loaded', () => {
    expect(read('![Logo](https://a.com/l.png)')).toEqual([
      'Logo (a.com)',
      [['text_link', 'Logo (a.com)', 'https://a.com/l.png']],
    ]);
  });
});

describe('blocks', () => {
  it('headings are bold, and lists have bullets', () => {
    expect(read('## The **big** one\n\n- a\n  * b\n1. c\n- [x] d\n\n---')).toEqual([
      'The big one\n\n• a\n  • b\n1. c\n☑ d\n\n———',
      [['bold', 'The big one']],
    ]);
  });

  it('code keeps every character, also when it is never closed', () => {
    const code = 'if (a * b) {\n  # no **bold**\n}';
    expect(read(`x\n\`\`\`js\n${code}\n\`\`\`\ny`)).toEqual([`x\n${code}\ny`, [['pre', code, 'js']]]);
    expect(read(`\`\`\`\n${code}`)).toEqual([code, [['pre', code]]]);
  });

  it('quotes are one quotation', () => {
    expect(read('> a **b**\n> c\n\nd')).toEqual([
      'a b\nc\n\nd',
      [
        ['blockquote', 'a b\nc'],
        ['bold', 'b'],
      ],
    ]);
  });

  it('tables become lists a phone can show', () => {
    expect(read('| Name | Price |\n|---|---:|\n| Tea | **5** |\n| Milk | 3 |\nend')[0]).toBe(
      '• Tea: 5\n• Milk: 3\nend',
    );
    expect(read('| Name | Price | Shop |\n|---|---|---|\n| Tea | 5 | [A](https://a.com) |')[0]).toBe(
      '• Tea\n   Price: 5\n   Shop: A (a.com)',
    );
  });

  it('a long line of marks takes no time', () => {
    const start = performance.now();
    for (const piece of ['*', '**a', '_a ', '[', '[a](', '`', '~~a', '![[', '<http://', '| '])
      fromMarkdown(piece.repeat(3000));
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('messages', () => {
  it('marks stay in place across a split', () => {
    const formatted = fromMarkdown(`${'a'.repeat(6)} **${'b'.repeat(6)} ${'c'.repeat(6)}** d`);
    const parts = splitMessage(formatted, 14);
    expect(parts.map(p => p.text)).toEqual(['aaaaaa bbbbbb', 'cccccc d']);
    expect(parts.map(marks)).toEqual([[['bold', 'bbbbbb']], [['bold', 'cccccc']]]);
  });

  it('a result that did not finish has its line first, unmarked', () => {
    const result = resultText('capped', undefined, '**So far**') as { text: string; entities: Entity[] };
    expect(result.text).toMatch(/step limit[^]*\n\nSo far$/);
    expect(marks(result)).toEqual([['bold', 'So far']]);
    // An error is not the model's Markdown.
    expect(resultText('failed', 'bad *x*', '')).toMatch(/bad \*x\*$/);
  });
});
