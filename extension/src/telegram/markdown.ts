// The agent's Markdown as Telegram shows it: plain text, and a list of what is bold, a link or code in it. Telegram
// gets the text without a parse mode, so nothing a page or the model wrote can become markup. What is not understood
// here stays as it was written.

/** https://core.telegram.org/bots/api#messageentity; offsets count UTF-16 units, as JavaScript does. */
export interface Entity {
  type: 'bold' | 'italic' | 'strikethrough' | 'code' | 'pre' | 'text_link' | 'blockquote';
  offset: number;
  length: number;
  url?: string;
  language?: string;
}

export interface Formatted {
  text: string;
  entities: Entity[];
}

type Style = Omit<Entity, 'offset' | 'length'>;

class Writer implements Formatted {
  text = '';
  entities: Entity[] = [];
  /** The style each entity was made for: what one mark covers becomes one entity, also around code. */
  readonly #of = new Map<Style, Entity>();

  add(text: string, styles: readonly Style[] = []): void {
    if (!text) return;
    for (const style of styles) {
      const open = this.#of.get(style);
      if (open && open.offset + open.length === this.text.length) open.length += text.length;
      else {
        const entity = { ...style, offset: this.text.length, length: text.length };
        this.#of.set(style, entity);
        this.entities.push(entity);
      }
    }
    this.text += text;
  }
}

const SCHEMES = new Set(['http:', 'https:', 'mailto:']);

function webAddress(address: string): URL | null {
  try {
    const url = new URL(address);
    return SCHEMES.has(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

const hostOf = (url: URL) => (url.protocol === 'mailto:' ? url.pathname : url.host);

/** Whether a link's text is its host or an address on it, so it does not hide where the link goes. */
function namesHost(text: string, url: URL): boolean {
  const value = text.trim().toLowerCase();
  const named = webAddress(/^[a-z][a-z0-9+.-]*:/.test(value) ? value : `https://${value}`);
  return value === hostOf(url).toLowerCase() || (!!named && named.host !== '' && named.host === url.host);
}

const INLINE = new RegExp(
  [
    /\\(?<escaped>[!-/:-@[-`{-~])/,
    /(?<ticks>`+)(?<code>.*?[^`])\k<ticks>(?!`)/,
    /!?\[(?<label>(?:\\.|[^[\]\\]|\[[^[\]]*\])*)\]\(\s*<?(?<href>[^\s<>()]*(?:\([^\s()]*\)[^\s<>()]*)*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/,
    /<(?<auto>(?:https?:\/\/|mailto:)[^\s<>]+)>/,
    // A bare address stays as it is, with its underscores; Telegram makes a link of it.
    /(?<bare>https?:\/\/[^\s<>*)\]]+)/,
    /\*\*\*(?=\S)(?<both>.*?\S)\*\*\*/,
    /\*\*(?=\S)(?<bold>.*?\S)\*\*(?!\*)/,
    /(?<![\p{L}\p{N}_])__(?=\S)(?<bold2>.*?\S)__(?![\p{L}\p{N}_])/u,
    /~~(?=\S)(?<struck>.*?\S)~~/,
    /\*(?=[^\s*])(?<italic>(?:\*\*[^*]+\*\*|[^*])*?[^\s*]|\*\*[^*]+\*\*)\*(?!\*)/,
    /(?<![\p{L}\p{N}_])_(?=[^\s_])(?<italic2>(?:[^_]|(?<=[\p{L}\p{N}])_(?=[\p{L}\p{N}]))*?[^\s_])_(?![\p{L}\p{N}_])/u,
  ]
    .map(part => part.source)
    .join('|'),
  'gu',
);

/** Writes a line's text with its marks. A link inside a link, or bold inside bold, adds nothing. */
function inline(out: Writer, text: string, styles: readonly Style[] = []): void {
  const inside = (type: Style['type']) => styles.some(s => s.type === type);
  const styled = (content: string, ...types: Array<'bold' | 'italic' | 'strikethrough'>) =>
    inline(out, content, [...styles, ...types.filter(type => !inside(type)).map(type => ({ type }))]);
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    out.add(text.slice(at, match.index), styles);
    at = match.index + match[0].length;
    const g = match.groups!;
    const bold = g.bold ?? g.bold2;
    const italic = g.italic ?? g.italic2;
    if (g.escaped) out.add(g.escaped, styles);
    else if (g.code !== undefined) {
      // Telegram allows no other mark on code, other than the quotation it is in.
      const code = g.code.replace(/^ (.*[^ ].*) $/, '$1');
      out.add(code, [...styles.filter(s => s.type === 'blockquote'), { type: 'code' }]);
    } else if (g.label !== undefined) link(out, g.label, g.href, styles, inside('text_link'));
    else if (g.auto) out.add(g.auto.replace(/^mailto:/, ''), styles);
    else if (g.bare) out.add(g.bare, styles);
    else if (g.both) styled(g.both, 'bold', 'italic');
    else if (bold) styled(bold, 'bold');
    else if (g.struck) styled(g.struck, 'strikethrough');
    else if (italic) styled(italic, 'italic');
  }
  out.add(text.slice(at), styles);
}

/** A link says where it goes, as in the side panel: its text comes from the model, or from a page through it. */
function link(out: Writer, label: string, href: string, styles: readonly Style[], nested: boolean): void {
  const url = webAddress(href);
  if (!url || nested) return inline(out, label, styles);
  const before = out.text.length;
  const marks: Style[] = [...styles, { type: 'text_link', url: url.href }];
  inline(out, label || hostOf(url), marks);
  // The site is part of the link: on its own, Telegram would make it a link to the site's front page.
  if (!namesHost(out.text.slice(before), url)) out.add(` (${hostOf(url)})`, marks);
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map(cell => cell.replace(/\\\|/g, '|').trim());

/** A table is too wide for a phone: each row becomes an item, and its cells are named by their columns. */
function table(out: Writer, head: string[], rows: string[][]): void {
  rows.forEach((cells, i) => {
    out.add(i ? '\n• ' : '• ');
    inline(out, cells[0] ?? '', [{ type: 'bold' }]);
    if (head.length === 2) {
      if (cells[1]) out.add(': ');
      return inline(out, cells[1] ?? '');
    }
    cells.slice(1).forEach((cell, n) => {
      if (!cell) return;
      out.add('\n   ');
      if (head[n + 1]) {
        inline(out, head[n + 1]);
        out.add(': ');
      }
      inline(out, cell);
    });
  });
}

function line(out: Writer, text: string, styles: readonly Style[] = []): void {
  const heading = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(text);
  if (heading) return inline(out, heading[1], [...styles, { type: 'bold' }]);
  if (/^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(text)) return out.add('———', styles);
  const item = /^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(text);
  if (!item) return inline(out, text.trimEnd(), styles);
  out.add(`${item[1]}${item[2] === undefined ? '•' : item[2] === ' ' ? '☐' : '☑'} `, styles);
  inline(out, item[3].trimEnd(), styles);
}

export function fromMarkdown(markdown: string): Formatted {
  const out = new Writer();
  const lines = markdown.replace(/\r\n?/g, '\n').trim().split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i) out.add('\n');
    const fence = FENCE.exec(lines[i]);
    if (fence) {
      const end = lines.findIndex(
        (l, n) => n > i && l.trim().startsWith(fence[1]) && !l.trim().replaceAll(fence[1][0], ''),
      );
      // A fence that is never closed runs to the end.
      const code = lines.slice(i + 1, end < 0 ? undefined : end).join('\n');
      out.add(code, [{ type: 'pre', ...(fence[2] ? { language: fence[2] } : {}) }]);
      i = end < 0 ? lines.length : end;
    } else if (/^\s{0,3}>/.test(lines[i])) {
      const quote: Style = { type: 'blockquote' };
      for (let first = true; /^\s{0,3}>/.test(lines[i] ?? ''); i++, first = false) {
        if (!first) out.add('\n', [quote]);
        line(out, lines[i].replace(/^\s{0,3}>\s?/, ''), [quote]);
      }
      i--;
    } else if (lines[i].includes('|') && lines[i + 1]?.includes('|') && TABLE_RULE.test(lines[i + 1])) {
      const head = cellsOf(lines[i]);
      const rows: string[][] = [];
      for (i += 2; lines[i]?.includes('|'); i++) rows.push(cellsOf(lines[i]));
      table(out, head, rows);
      i--;
    } else line(out, lines[i]);
  }
  return { text: out.text, entities: out.entities };
}
