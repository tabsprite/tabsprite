// Runs on `agy`, with a fake helper that plays its part: what a task is given, that calls go through the browser layer
// and our checks, and how a run ends.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import type { LoopOptions } from '@src/agent/loop';
import { FakeHost, FakeLayer, failed, ok, receipt } from '@src/agent/testing/fake-layer';
import { toolsForRun } from '@src/agent/tools';
import { agyModels } from '@src/llm/antigravity';
import { byPrice, planRoles } from '@src/llm/plan';
import { activeBranch, appendEntry, createConversation } from '@src/store/conversations';
import { closeDb } from '@src/store/db';
import * as settings from '@src/store/settings';
import type { MessagePart } from '@src/store/types';
import type { AgentEvent as PanelAgentEvent } from '@src/ui/protocol';
import { BridgeError } from '../../../../../packages/bridge-protocol/index';
import type { AgentEvent, AgentInput, AgentTask } from '../../../../../packages/bridge-protocol/index';
import { DelegatedRun } from '../antigravity-run';
import { HelperClient } from '../client';

type End = Extract<AgentEvent, { type: 'turn' }>['end'];
type Result = Extract<AgentInput, { type: 'result' }>;
/** `agy`'s side of a task: what it is told, and what it says and calls. */
interface Agy {
  task: AgentTask;
  prompt: () => Promise<string>;
  say: (text: string) => void;
  context: (used: number, window: number) => void;
  call: (name: string, input?: Record<string, unknown>) => Promise<Result>;
  end: (end?: End) => void;
  fail: (code: BridgeError['code']) => void;
  interrupts: () => number;
}

beforeEach(() => vi.stubGlobal('chrome', { runtime: {} }));
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
});

function helper(play: (agy: Agy) => Promise<void>) {
  let closed = false;
  vi.spyOn(HelperClient.prototype, 'agent').mockImplementation((task, signal, emit) => {
    const ended = Promise.withResolvers<never>();
    signal.addEventListener('abort', () => {
      closed = true;
      ended.reject(new BridgeError('cancelled'));
    });
    const prompts: string[] = [];
    let interrupts = 0;
    const results = new Map<string, (r: Result) => void>();
    let next = 0;
    void play({
      task,
      prompt: async () => {
        await vi.waitFor(() => expect(prompts.length).toBeGreaterThan(0));
        return prompts.shift()!;
      },
      say: text => emit({ type: 'text', text }),
      context: (used, window) => emit({ type: 'context', used, window }),
      call: (name, input = {}) =>
        new Promise(resolve => {
          const callId = `c${++next}`;
          results.set(callId, resolve);
          emit({ type: 'call', callId, name, input });
        }),
      end: (end = 'complete') =>
        emit({ type: 'turn', end, usage: { input: 10, output: 2, cacheRead: 1, reasoning: 1 } }),
      fail: code => ended.reject(new BridgeError(code)),
      interrupts: () => interrupts,
    });
    return {
      ended: ended.promise,
      send: input => {
        if (input.type === 'prompt') prompts.push(input.parts.map(p => ('text' in p ? p.text : '[image]')).join('\n'));
        else if (input.type === 'interrupt') interrupts++;
        else results.get(input.callId)?.(input);
      },
    };
  });
  return { closed: () => closed };
}

async function run(layer: FakeLayer, extra: Partial<LoopOptions> = {}, before: MessagePart[][] = []) {
  const c = await createConversation({ mode: 'ask' });
  const user = (text: string) => ({ role: 'user' as const, parts: [{ type: 'text' as const, text }] });
  for (const parts of before) {
    await appendEntry(c.id, { type: 'message', message: user('Earlier') });
    await appendEntry(c.id, { type: 'message', message: { role: 'assistant', parts } });
  }
  await appendEntry(c.id, { type: 'message', message: user('Buy milk') });
  const events: PanelAgentEvent[] = [];
  const loop = new DelegatedRun({
    conversationId: c.id,
    runId: 'r1',
    model: {
      ref: { providerId: 'antigravity', model: 'gemini-helium' },
      chat: null as never,
      profile: { contextWindow: 100_000, maxOutput: 8_000, vision: true, reasoning: 'always' },
      reasoning: 'medium',
    },
    system: 'The rules.',
    tools: toolsForRun({ vision: true }),
    layer,
    host: new FakeHost(),
    signal: new AbortController().signal,
    emit: e => events.push(e),
    turnCap: 100,
    ...extra,
  });
  const end = await loop.run();
  const branch = await activeBranch(c.id);
  return { end, loop, events, branch };
}

const page = (rev: number) => ({ tabId: 1, url: 'https://x/', title: 'X', rev, changed: 'diff' as const });
const clicked = ok('clicked', { receipt: receipt(), page: page(4) });
const unseen = ok('n', { receipt: receipt({ effect: { verdict: 'unattributable', signals: [] } }), page: page(3) });

describe('a run on agy', () => {
  it('gives agy the rules, the tools and the task, and carries out its calls in the layer', async () => {
    const layer = new FakeLayer({ click: () => clicked });
    let task!: AgentTask;
    let prompt = '';
    let result!: Result;
    const fake = helper(async agy => {
      task = agy.task;
      prompt = await agy.prompt();
      agy.say('Adding ');
      agy.say('it.');
      result = await agy.call('click', { target: { ref: 'a1' } });
      await agy.call('done', { outcome: 'success', summary: 'Milk is in the cart.' });
    });
    const call = { type: 'tool-call' as const, toolCallId: 'x', toolName: 'read', input: { tabId: 1 } };
    const { end, events, branch } = await run(layer, {}, [[{ type: 'text', text: 'Before.' }, call]]);

    expect(end).toMatchObject({ status: 'done', outcome: 'success', summary: 'Milk is in the cart.' });
    expect(task).toMatchObject({ model: 'gemini-helium-medium', instructions: 'The rules.' });
    expect(task.tools.map(t => t.name)).toEqual(toolsForRun({ vision: true }).map(t => t.name));
    expect(task.tools.map(t => t.name)).not.toContain('eval');
    expect(prompt).toMatch(
      /Earlier[\s\S]*Before\.\n\(called read[\s\S]*<user-message>\nBuy milk\n[\s\S]*<browser-state>/,
    );
    expect(layer.calls.filter(c => c.tool === 'click')[0].args).toEqual({ target: { ref: 'a1' }, observe: 'diff' });
    expect(result.text).toMatch(/^clicked\n<browser-state>/);
    expect(fake.closed()).toBe(true);

    // The same records as our own loop writes: the reply with its call, the intent, then the result.
    const own = branch.slice(
      branch.findIndex(e => e.type === 'message' && e.message.role === 'user' && !e.appOwned) + 1,
    );
    const reply = own.findIndex(
      e => e.type === 'message' && e.message.parts.some(p => p.type === 'tool-call' && p.toolName === 'click'),
    );
    expect(own.slice(reply, reply + 3).map(e => e.type)).toEqual(['message', 'intent', 'message']);
    expect(own[reply]).toMatchObject({ message: { parts: [{ text: 'Adding it.' }, { toolName: 'click' }] } });
    const rows = events.filter(e => e.type === 'tool_execution_start' || e.type === 'tool_execution_end');
    const replies = new Set(events.flatMap(e => (e.type === 'message_start' ? [e.id] : [])));
    expect(rows.length).toBe(4);
    expect(rows.every(e => replies.has(e.messageId))).toBe(true);
    expect(events[0].type).toBe('agent_start');
    expect(events.at(-1)?.type).toBe('agent_end');
  });

  it("keeps agy's count of the context with each reply, and learns a window that changed", async () => {
    const learn = vi.spyOn(settings, 'learnFacts').mockResolvedValue();
    helper(async agy => {
      await agy.prompt();
      agy.context(12_000, 100_000);
      agy.say('Looking.');
      await agy.call('click', { target: { ref: 'a1' } });
      agy.context(15_000, 200_000);
      agy.context(16_000, 200_000);
      await agy.call('done', { outcome: 'success', summary: 'Done.' });
    });
    const { events } = await run(new FakeLayer({ click: () => clicked }));
    const sizes = events.flatMap(e =>
      e.type === 'message_end' && e.entry.kind === 'assistant' && e.entry.context ? [e.entry.context] : [],
    );
    expect(sizes).toEqual([12_000, 16_000]);
    expect(learn.mock.calls).toEqual([['antigravity', undefined, 'gemini-helium', { contextWindow: 200_000 }]]);
  });

  it('refuses a tool the run does not have, and never sends it to the layer', async () => {
    const layer = new FakeLayer();
    let text = '';
    helper(async agy => {
      await agy.prompt();
      text = (await agy.call('eval', { code: '1' })).text;
      agy.say('Sorry.');
      agy.end();
    });
    const { end } = await run(layer);
    expect(text).toContain('not available');
    expect(layer.started).not.toContain('eval');
    expect(end).toMatchObject({ status: 'done', outcome: 'success' });
  });

  it('hands a step of the user to the user, and shows it on the call', async () => {
    const details = { reason: 'pay', target: 'Pay', site: 'x', hasBrowserHandler: false };
    const layer = new FakeLayer({ click: () => failed('USER_STEP', 'pay', { details: details as never }) });
    const person = new FakeHost();
    helper(async agy => {
      await agy.prompt();
      expect((await agy.call('click', { target: { ref: 'a1' } })).text).toContain(
        'hand-over: the user pressed Done for the step',
      );
      await agy.call('done', { outcome: 'success', summary: 'Paid.' });
    });
    const { events } = await run(layer, { host: person });
    expect(person.handovers).toMatchObject([{ toolCallId: 'c1', details }]);
    const waiting = events.find(e => e.type === 'tool_execution_update');
    const started = events.find(e => e.type === 'message_start');
    expect(waiting).toMatchObject({ messageId: (started as { id: string }).id, row: { status: 'waiting' } });
  });

  it('takes a success whose result was not seen as partial, after refusing it once', async () => {
    let first!: Result;
    helper(async agy => {
      await agy.prompt();
      await agy.call('click', { target: { ref: 'a1' } });
      first = await agy.call('done', { outcome: 'success', summary: 'Done.' });
      await agy.call('done', { outcome: 'success', summary: 'Done.' });
    });
    const { end } = await run(new FakeLayer({ click: () => unseen }));
    expect(first).toMatchObject({ isError: true, text: expect.stringContaining('refused') });
    expect(end).toMatchObject({ status: 'done', outcome: 'partial' });
  });

  it('asks once for done after an action, then takes plain words as partial', async () => {
    let asked = '';
    helper(async agy => {
      await agy.prompt();
      await agy.call('click', { target: { ref: 'a1' } });
      agy.say('All good.');
      agy.end();
      asked = await agy.prompt();
      agy.say('Really.');
      agy.end();
    });
    const { end } = await run(new FakeLayer({ click: () => clicked }));
    expect(asked).toContain('finish with `done`');
    expect(end).toMatchObject({ status: 'done', outcome: 'partial', usage: { input: 20, output: 4 } });
  });

  it.each([
    ['limit', 'quota'],
    ['failed', '(failed)'],
    ['refused', '(refused)'],
  ] as const)('ends as failed when a turn ends as %s', async (end, words) => {
    helper(async agy => {
      await agy.prompt();
      agy.end(end);
    });
    const result = await run(new FakeLayer());
    expect(result.end).toMatchObject({ status: 'failed', cause: 'provider', reason: expect.stringContaining(words) });
  });

  it('does not take silence for success', async () => {
    helper(async agy => {
      await agy.prompt();
      agy.end();
    });
    expect((await run(new FakeLayer())).end.status).toBe('failed');
  });

  it('explains why the helper ended the task, and keeps what was said', async () => {
    helper(async agy => {
      await agy.prompt();
      agy.say('Let me see');
      agy.fail('forbidden');
    });
    const { end, branch } = await run(new FakeLayer());
    expect(end).toMatchObject({ status: 'failed', reason: expect.stringContaining('something other than') });
    expect(JSON.stringify(branch)).toContain('Let me see');
  });

  it('gives a message sent meanwhile to agy before its next action', async () => {
    const queue: string[] = [];
    const layer = new FakeLayer({ click: () => clicked });
    let skipped!: Result;
    let told = '';
    let interrupts = 0;
    helper(async agy => {
      await agy.prompt();
      queue.push('Oat milk!');
      skipped = await agy.call('click', { target: { ref: 'a1' } });
      await vi.waitFor(() => expect(agy.interrupts()).toBe(1));
      interrupts = agy.interrupts();
      agy.end('interrupted');
      told = await agy.prompt();
      agy.say('Oat milk then.');
      agy.end();
    });
    const { end } = await runWith(
      layer,
      () => queue.length > 0,
      () => queue.splice(0),
    );
    expect(skipped.text).toContain('skipped: the user sent a message.');
    expect(interrupts).toBe(1);
    expect(layer.started).not.toContain('click');
    expect(told).toContain('<user-message>\nOat milk!');
    expect(end.outcome).toBe('success');
  });

  it('stops on repeated failures, and lets agy say honestly what it did', async () => {
    let note = '';
    let late!: Result;
    helper(async agy => {
      await agy.prompt();
      for (let i = 0; i < 5; i++) await agy.call('click', { target: { ref: `a${i}` } });
      agy.end('interrupted');
      note = await agy.prompt();
      late = await agy.call('click', { target: { ref: 'a9' } });
      await agy.call('done', { outcome: 'success', summary: 'Nothing worked.' });
    });
    const layer = new FakeLayer({ click: () => failed('NOT_FOUND') });
    const { end } = await run(layer);
    expect(note).toContain('Only done is available now');
    expect(late.text).toContain('skipped');
    expect(layer.started.filter(n => n === 'click')).toHaveLength(5);
    expect(end).toMatchObject({ outcome: 'partial', cause: 'guard_errors', summary: 'Nothing worked.' });
  });

  it('ends at the turn limit, open to Continue', async () => {
    helper(async agy => {
      await agy.prompt();
      await agy.call('snapshot', {});
      await agy.call('snapshot', {});
      agy.end('interrupted');
      await agy.prompt();
      agy.say('Not finished.');
      agy.end();
    });
    expect((await run(new FakeLayer(), { turnCap: 2 })).end).toMatchObject({ status: 'capped', outcome: 'partial' });
  });

  it('stops at once when the user presses Stop', async () => {
    const controller = new AbortController();
    const fake = helper(async agy => {
      await agy.prompt();
      agy.say('Working');
      controller.abort();
    });
    const { end } = await run(new FakeLayer(), { signal: controller.signal });
    expect(end.status).toBe('stopped');
    expect(fake.closed()).toBe(true);
  });
});

/** A run with a queue of messages; `hasSteering` is set after construction, as the run manager does. */
async function runWith(layer: FakeLayer, hasSteering: () => boolean, takeSteering: () => string[]) {
  const original = DelegatedRun.prototype.run;
  vi.spyOn(DelegatedRun.prototype, 'run').mockImplementation(function (this: DelegatedRun) {
    this.hasSteering = hasSteering;
    return original.call(this);
  });
  return run(layer, { takeSteering });
}

it('offers one model for all its efforts, without orchestrators and other vendors', () => {
  const ids = ['low', 'medium', 'high', 'xhigh'].flatMap(e => [
    `gemini-helium-${e}`,
    `gemini-4-neon-${e}`,
    `claude-x-${e}`,
  ]);
  const models = agyModels([...ids, 'gemini-pro-orchestrator', 'gemini-half-low']);
  expect(models).toEqual(['gemini-helium', 'gemini-4-neon']);
  const names = ['gemini-4-carbon', 'gemini-x', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-helium'];
  expect(byPrice(names, name => name)).toEqual(names.toReversed().toSpliced(3, 2, 'gemini-4-carbon', 'gemini-x'));
  expect([...planRoles(models)]).toEqual([
    ['gemini-helium', 'recommended'],
    ['gemini-4-neon', 'complex'],
  ]);
});
