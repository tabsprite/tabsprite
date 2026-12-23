import { describe, expect, it } from 'vitest';
import { activityLine, maskArgs } from '../activity-label';
import type { ToolRow } from '@src/ui/protocol';
import { runRows } from '@src/ui/protocol';

const row = (tool: string, args: unknown, result?: unknown): ToolRow => ({
  toolCallId: 'x',
  tool,
  args,
  status: 'done',
  result,
});

describe('activity rows', () => {
  it('names the target without its ref, with the effect and how a write was allowed', () => {
    const line = activityLine(
      row(
        'click',
        {},
        {
          ok: true,
          receipt: {
            target: '[a2] button «Send»',
            sensitive: 'submit',
            allowedBy: 'site-rule',
            effect: { verdict: 'none', signals: [] },
          },
        },
      ),
    );
    expect(line.label).toBe('Clicked button «Send»');
    expect(line.tags).toEqual(['no effect', "submit · allowed by the site's rule"]);
  });

  it('marks an address the agent wrote', () => {
    expect(activityLine(row('navigate', { url: 'https://a.example/' })).details).toEqual([
      'Address written by the agent',
    ]);
    expect(activityLine(row('navigate', { action: 'back' })).details).toEqual([]);
  });

  it('shows requests seen during an unclassified action as a plain detail, never for a classified one', () => {
    const signals = ['request: POST «/api/search»', 'request: GET «/img.png»'];
    expect(
      activityLine(row('click', {}, { receipt: { target: 'x', effect: { verdict: 'changed', signals } } })).details,
    ).toEqual(['Observed POST /api/search during this action; no approval was requested.']);
    expect(
      activityLine(
        row('click', {}, { receipt: { target: 'x', sensitive: 'submit', effect: { verdict: 'changed', signals } } }),
      ).details,
    ).toEqual([]);
  });

  it('counts fill_form fields and says why it failed', () => {
    const line = activityLine(
      row(
        'fill_form',
        { fields: [{}, {}, {}], submit: { ref: 'a1' } },
        { ok: false, error: { code: 'USER_STEP', message: '' } },
      ),
    );
    expect(line.label).toBe('Filled 3 fields and submitted');
    expect(line.reason).toBe('left for you to do');
  });

  it('says that an action was not done, on what, and why', () => {
    const failed = (tool: string, error: object, args = {}) => {
      const { label, reason } = activityLine({ ...row(tool, args, { ok: false, error }), status: 'failed' });
      return [label, reason];
    };
    const target = 'link «Billing»';
    expect(failed('click', { code: 'USER_STEP', delivered: false, details: { target } })).toEqual([
      "Couldn't click link «Billing»",
      'left for you to do',
    ]);
    expect(failed('click', { code: 'DISABLED', message: 'link «Keys» is disabled', delivered: false })).toEqual([
      "Couldn't click link «Keys»",
      'it is disabled',
    ]);
    // Input may have reached the page: it does not say that the click did not happen.
    expect(failed('click', { code: 'TIMEOUT', message: '', delivered: 'unknown' })[0]).toBe('Clicked ');
    // Quoted text that is not the target is not taken for it, and a code without words is shown as it is.
    expect(failed('click', { code: 'TARGET_CHANGED', message: 'The tab left «a.example»', delivered: false })[0]).toBe(
      "Couldn't click ",
    );
    expect(failed('press', { code: 'INTERNAL', message: '', delivered: false }, { keys: 'Enter' })).toEqual([
      "Couldn't press Enter",
      'INTERNAL',
    ]);
  });

  it('masks typed values', () => {
    expect(maskArgs({ target: { ref: 'a1' }, value: 'hunter2' })).toEqual({
      target: { ref: 'a1' },
      value: '(7 characters)',
    });
    expect(maskArgs({ fields: [{ ref: 'a1', value: '4111' }] })).toEqual({
      fields: [{ ref: 'a1', value: '(4 characters)' }],
    });
  });

  it('names the page read when the run began', () => {
    expect(activityLine(row('opened', undefined)).label).toBe('Looked at the page');
  });

  it('says what a read took: the page, more of it, or one element', () => {
    expect(activityLine(row('read', {})).label).toBe("Read the page's text");
    expect(activityLine(row('read', { offset: 20_000 })).label).toBe("Read more of the page's text");
    expect(activityLine(row('read', { ref: 'a4' })).label).toBe('Read the text of one element');
  });
});

describe('the rows of a run', () => {
  const done = (status: ToolRow['status']): ToolRow => ({ toolCallId: status, tool: 'done', args: {}, status });

  it('puts the page read at the start first and leaves out a done that went through', () => {
    const rows = runRows([row('click', {}), done('done')], { messageId: 'u1' });
    expect(rows.map(r => r.tool)).toEqual(['opened', 'click']);
    expect(rows[0]).toMatchObject({ toolCallId: 'opened:u1', status: 'done' });
  });

  it('keeps a done that was refused or skipped, and shows nothing for a done alone', () => {
    expect(runRows([done('failed'), done('skipped')]).map(r => r.status)).toEqual(['failed', 'skipped']);
    expect(runRows([done('done')])).toEqual([]);
  });
});
