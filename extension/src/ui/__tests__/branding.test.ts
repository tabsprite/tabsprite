// The product is TabSprite. Upstream's text comes in with every merge, so this finds its name where users would see it.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
const LANGUAGES = ['en', 'zh_CN', 'zh_TW'];

/** Strings that name Nanobrowser on purpose: the credit, and the data its version 0.2 left. */
const ALLOWED = ['about.basedOn', 'data.previousHint', 'data.previousHintOne'];

describe('the product name', () => {
  it.each(LANGUAGES)('is TabSprite in the %s catalogue', language => {
    const strings = JSON.parse(read(`src/ui/locales/${language}.json`)) as Record<string, string>;
    const wrong = Object.keys(strings).filter(key => /nanobrowser/i.test(strings[key]) && !ALLOWED.includes(key));
    expect(wrong).toEqual([]);
  });

  it.each(LANGUAGES)("is TabSprite in Chrome's own %s strings", language => {
    const text = read(`public/_locales/${language}/messages.json`);
    expect(text).toContain('TabSprite');
    expect(text).not.toMatch(/nanobrowser/i);
  });

  it('is not Nanobrowser in any page title', () => {
    const pages = readdirSync('entrypoints', { recursive: true, encoding: 'utf8' }).filter(p => p.endsWith('.html'));
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) expect(read(`entrypoints/${page}`), page).not.toMatch(/nanobrowser/i);
  });
});
