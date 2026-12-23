import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayEntry, ToolRow } from '@src/ui/protocol';
import { EDIT_EVERY_MS, Progress } from '../progress';
import { progressText, rowsSince, stepLine } from '../render';

const row = (tool: string, args: unknown = {}, change: Partial<ToolRow> = {}): ToolRow => ({
  toolCallId: 'c',
  tool,
  args,
  status: 'done',
  ...change,
});

describe('a step', () => {
  it('names the site, not the whole address', () => {
    const url = 'https://mail.example.com/reset?token=secret#x';
    expect(stepLine(row('navigate', { url }))).toBe('✓ Went to mail.example.com');
    expect(stepLine(row('tabs', { action: 'open', url }))).toBe('✓ Opened a tab: mail.example.com');
    expect(stepLine(row('navigate', { action: 'back' }))).toBe('✓ Went to back');
  });

  it('never has what was typed', () => {
    const result = { receipt: { target: '[a1] textbox «Name»' } };
    const lines = [
      stepLine(row('type', { text: 'hunter2' }, { result })),
      stepLine(row('set', { value: 'hunter2' }, { result })),
      stepLine(row('fill_form', { fields: [{ value: 'hunter2' }], submit: true })),
      stepLine(row('handle_dialog', { promptText: 'hunter2' })),
    ];
    expect(lines[0]).toBe('✓ Typed into textbox «Name»');
    expect(lines.join()).not.toContain('hunter2');
  });

  it('is one short line, whatever the page calls its button', () => {
    const line = stepLine(row('click', {}, { result: { receipt: { target: `a\n‮${'b'.repeat(500)}` } } }))!;
    expect(line).not.toMatch(/[\n‮]/);
    expect(line.length).toBeLessThan(100);
  });

  it('is left out while it runs, when it was skipped, and for the end', () => {
    expect(stepLine(row('click', {}, { status: 'running' }))).toBeNull();
    expect(stepLine(row('click', {}, { status: 'skipped' }))).toBeNull();
    expect(stepLine(row('done'))).toBeNull();
    expect(stepLine(row('click', { target: { name: 'Go' } }, { status: 'failed' }))).toBe('✗ Clicked Go');
    const error = { code: 'USER_STEP', delivered: false, details: { target: 'link «Billing»' } };
    expect(stepLine(row('click', {}, { status: 'failed', result: { error } }))).toBe(
      "✗ Couldn't click link «Billing» · left for you to do",
    );
  });

  it('belongs to the last run only', () => {
    const reply = (at: string, tool: string) =>
      ({ kind: 'assistant', id: at, text: '', at, tools: [row(tool)] }) as DisplayEntry;
    const rows = rowsSince([reply('2026-01-01', 'click'), reply('2026-01-03', 'read')], '2026-01-02');
    expect(rows.map(r => r.tool)).toEqual(['read']);
  });
});

it('the text has the last five steps and counts all', () => {
  const text = progressText('running', ['1', '2', '3', '4', '5', '6']);
  expect(text).toBe('⏳ Working… · steps: 6\n\n2\n3\n4\n5\n6');
  expect(progressText('done', [], 65_000)).toBe('✅ Finished · 1m 5s');
  expect(progressText('interrupted', [], 65_000)).toBe('⚠️ Interrupted');
});

describe('the message', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const setup = (id: number | null = 7) => {
    const edits: string[] = [];
    const hooks = {
      say: vi.fn(async () => id),
      edit: async (_: number, text: string) => void edits.push(text),
      update: async () => undefined,
    };
    return { edits, hooks, progress: new Progress(hooks) };
  };

  it('is edited once for steps that come close together', async () => {
    const { edits, hooks, progress } = setup();
    progress.show('Got it');
    progress.step(row('click'));
    progress.step(row('scroll'));
    await vi.advanceTimersByTimeAsync(EDIT_EVERY_MS);
    expect(edits).toEqual(['⏳ Working… · steps: 2\n\n✓ Clicked\n✓ Scrolled']);
    await vi.advanceTimersByTimeAsync(EDIT_EVERY_MS * 5);
    expect(edits).toHaveLength(1);
    progress.step(row('wait'));
    await vi.advanceTimersByTimeAsync(EDIT_EVERY_MS);
    expect(edits).toHaveLength(2);
    expect(hooks.say).toHaveBeenCalledTimes(1);
  });

  it('is not changed after it said how the run ended', async () => {
    const { edits, progress } = setup();
    progress.show('Got it');
    progress.step(row('click'));
    await progress.finish('stopped');
    await progress.finish('done');
    progress.status('running');
    await vi.advanceTimersByTimeAsync(EDIT_EVERY_MS * 3);
    expect(edits).toEqual([expect.stringContaining('Stopped')]);
  });

  it('shows a step that came before it was sent', async () => {
    const { edits, progress } = setup();
    progress.step(row('click'));
    progress.show('Got it');
    await vi.advanceTimersByTimeAsync(EDIT_EVERY_MS * 2);
    expect(edits).toEqual([expect.stringContaining('Clicked')]);
  });

  it('is left alone when it could not be sent', async () => {
    const { edits, progress } = setup(null);
    progress.show('Got it');
    progress.step(row('click'));
    await vi.advanceTimersByTimeAsync(EDIT_EVERY_MS * 2);
    await progress.finish('done');
    expect(edits).toEqual([]);
  });
});
