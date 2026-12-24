import { describe, expect, it, vi } from 'vitest';
import type { PanelConnection } from '@src/extension/run-manager';
import type { Capture } from '@src/extension/capture';
import { Journal } from '@src/extension/journal';
import type { OpenPrompt, PanelCommand, PanelEventBody, ToolRow } from '@src/ui/protocol';
import type { ProviderConfig } from '@src/store/settings';
import type { Conversation, LivePair, QueuedMessage, RunStatus } from '@src/store/types';
import type { Keyboard } from '../bot-api';
import { Bridge, containsCardNumber, readUpdate } from '../bridge';
import type { Formatted } from '../markdown';
import { modelKey } from '../model';
import type { TelegramState } from '../store';
import { OWNER, message, press, stateWith } from './fakes';

describe('who is heard', () => {
  const paired = stateWith();

  it("takes the owner's private messages", () => {
    expect(readUpdate(message(' buy milk '), paired)).toEqual({ kind: 'task', text: 'buy milk', messageId: 1 });
    expect(readUpdate(message(' buy milk ', { thread: 81 }), paired)).toEqual({
      kind: 'task',
      text: 'buy milk',
      messageId: 1,
      threadId: 81,
    });
    expect(readUpdate(message('/Stop@my_bot now', { thread: 81 }), paired)).toEqual({
      kind: 'command',
      name: 'stop',
      threadId: 81,
    });
    expect(readUpdate(message(undefined, { thread: 81 }), paired)).toEqual({ kind: 'drop' });
    const photo = message(undefined, { thread: 81 });
    Object.assign(photo.message!, { photo: [] });
    expect(readUpdate(photo, paired)).toEqual({ kind: 'unsupported', threadId: 81 });
    // Opening a new thread sends a service message first; it gets no answer.
    const opened = message(undefined, { thread: 81 });
    Object.assign(opened.message!, { forum_topic_created: { name: 'Flights', icon_color: 0 } });
    expect(readUpdate(opened, paired)).toEqual({ kind: 'drop' });
  });

  it('drops everyone else, groups, and other kinds of updates', () => {
    expect(readUpdate(message('hi', { from: 7 }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('hi', { chat: -100, type: 'group' }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('hi', { chat: 7 }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('hi', { bot: true }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate({ update_id: 1 }, paired)).toEqual({ kind: 'drop' });
  });

  it("takes a button only from the owner's own chat", () => {
    expect(readUpdate(press('deny:p1', { messageId: 8 }), paired)).toEqual({
      kind: 'press',
      pressId: 'press',
      action: 'deny',
      promptId: 'p1',
      messageId: 8,
      text: 'old card',
    });
    expect(readUpdate(press('allow:p1', { from: 7 }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate(press('allow:p1', { from: 7, chat: OWNER }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate(press('allow:p1', { chat: -100 }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate(press('approve-remember:p1'), paired)).toEqual({ kind: 'drop' });
    const bare = press('allow:p1');
    delete bare.callback_query!.message;
    expect(readUpdate(bare, paired)).toEqual({ kind: 'drop' });
    const pairing = { code: 'abc', expiresAt: Infinity };
    expect(readUpdate(press('allow:p1'), stateWith({ owner: null, pairing }))).toEqual({ kind: 'drop' });
  });

  it('pairs only with the code, in time, and only once', () => {
    const pairing = { code: 'abc', expiresAt: 1000 };
    const open = stateWith({ owner: null, pairing });
    expect(readUpdate(message('/start abc', { from: 7 }), open, 999)).toEqual({
      kind: 'pair',
      owner: { id: 7, name: 'Sam Lee' },
    });
    expect(readUpdate(message('/start abc'), open, 1000)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('/start abd'), open, 999)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('/start'), open, 999)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('do something'), open, 999)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('/start abc', { chat: -5, type: 'group' }), open, 999)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('/start abc', { from: 7 }), stateWith({ pairing }), 999)).toEqual({ kind: 'drop' });
  });
});

/** A RunManager in miniature: it keeps the order of events the real one has. */
function setup(initial: Partial<TelegramState> = {}, configuredProviders: ProviderConfig[] = []) {
  let state = stateWith(initial);
  const providers = configuredProviders;
  let defaultModel: LivePair['model'] | null = null;
  let defaultReasoning: LivePair['reasoning'] = 'medium';
  const live = new Map<string, LivePair>();
  const said: string[] = [];
  const sent: Array<{ text: string; threadId?: number }> = [];
  const keyboards: Array<Keyboard | undefined> = [];
  const commands: PanelCommand[] = [];
  const journal = new Journal();
  const running = new Set<string>();
  const conversations = new Map<string, Pick<Conversation, 'id' | 'mode'>>();
  const status = new Map<string, RunStatus>();
  const tabs = new Map<string, number[]>();
  const prompts: OpenPrompt[] = [];
  const returned: QueuedMessage[] = [];
  const edits: Array<[number, string]> = [];
  const pressed: Array<string | undefined> = [];
  let messageId = 100;
  let delivered = true;
  let subscribed: (() => void) | undefined;
  const photos: string[] = [];
  const photoThreads: Array<number | undefined> = [];
  const capture = vi.fn(async (_id: string, _tab: number): Promise<Capture> => ({
    ok: true,
    image: new Blob(['x']),
    url: 'https://a.com/x?key=1',
    title: 'My\npage',
  }));
  const promptPicture = vi.fn(async (_: string): Promise<Blob | null> => new Blob(['x']));
  const manager = {
    capture,
    promptPicture,
    isRunning: (id: string) => running.has(id),
    scope: { tabsOf: async (id: string) => tabs.get(id) ?? [] },
    snapshot: async (id: string) =>
      ({
        type: 'snapshot',
        conversation: conversations.get(id) ?? null,
        entries: [],
        status: status.get(id) ?? 'idle',
        queue: [],
        prompts: prompts.filter(p => p.conversationId === id),
        ...(live.has(id) ? { live: live.get(id) } : {}),
      }) as unknown as PanelEventBody,
    handle: async (connection: PanelConnection, command: PanelCommand) => {
      commands.push(command);
      const follow = (id: string) => {
        connection.unsubscribe?.();
        connection.conversationId = id;
        connection.unsubscribe = journal.subscribe(id, connection.sink);
      };
      if (command.type === 'subscribe') {
        // The real one reads the conversation first, so it never subscribes in the middle of an event.
        await Promise.resolve();
        connection.tabId = command.tabId;
        follow(command.conversationId!);
        // As the real one does after a restore.
        if (returned.length)
          connection.sink({
            type: 'queue',
            items: [],
            returned: returned.splice(0),
            seq: 0,
            conversationId: command.conversationId!,
          });
        subscribed?.();
        subscribed = undefined;
      } else if (command.type === 'send') {
        const id = command.conversationId ?? `c${conversations.size + 1}`;
        if (!command.conversationId) {
          conversations.set(id, { id, mode: command.mode });
          tabs.set(id, [command.tabId]);
          connection.tabId = command.tabId;
          follow(id);
        }
        if (command.model) live.set(id, { model: command.model, reasoning: command.reasoning });
        if (running.has(id)) emit(id, { type: 'queue', items: [{ id: 'q', text: command.text }] as never });
        else {
          running.add(id);
          emit(id, { type: 'message_end', entry: { kind: 'user', id: 'u', text: command.text, at: '' } });
          emit(id, { type: 'run_status', status: 'running' });
        }
      } else if (command.type === 'set-model') {
        live.set(command.conversationId, { model: command.model, reasoning: command.reasoning });
        defaultModel = command.model;
        defaultReasoning = command.reasoning;
      } else if (command.type === 'answer') {
        const answer = command.answer as string | { outcome: string };
        close(command.promptId, typeof answer === 'string' ? answer : answer.outcome);
      } else if (command.type === 'stop') {
        for (const p of prompts.filter(p => p.conversationId === command.conversationId)) close(p.id, 'withdrawn');
        end(command.conversationId, 'stopped');
      }
    },
  };
  const emit = (id: string, body: PanelEventBody) => journal.emit(id, body);
  const ask = (kind: OpenPrompt['kind'], data: Record<string, unknown>, conversationId = 'c1', id = 'p1') => {
    const prompt = { id, kind, conversationId, data, openedAt: '' };
    prompts.push(prompt);
    emit(conversationId, { type: 'prompt_open', prompt });
  };
  const close = (id: string, outcome: string) => {
    const at = prompts.findIndex(p => p.id === id);
    if (at < 0) return;
    const [prompt] = prompts.splice(at, 1);
    emit(prompt.conversationId, { type: 'prompt_closed', id, outcome });
  };
  const end = (id: string, how: RunStatus, text = '', reason?: string) => {
    if (text) emit(id, { type: 'message_end', entry: { kind: 'assistant', id: 'a', text, at: '', tools: [] } });
    if (running.has(id)) emit(id, { type: 'run_status', status: how, reason });
    running.delete(id);
  };
  const hooks = {
    say: async (text: string | Formatted, buttons?: Keyboard, threadId?: number) => {
      const plain = typeof text === 'string' ? text : text.text;
      said.push(plain);
      sent.push({ text: plain, threadId });
      keyboards.push(buttons);
      return delivered ? ++messageId : null;
    },
    edit: async (id: number, text: string) => void edits.push([id, text]),
    photo: async (_: Blob, caption: string, threadId?: number) => {
      if (delivered) {
        photos.push(caption);
        photoThreads.push(threadId);
      }
      return delivered;
    },
    pictures: async () => state.pictures !== false,
    answerPress: async (_: string, note?: string) => void pressed.push(note),
    update: async (change: (s: TelegramState) => TelegramState) => void (state = change(state)),
    openTab: vi.fn(async () => 9),
    models: async () => ({ providers, settings: { defaultModel, reasoning: defaultReasoning } }),
    setDefaultModel: async (pair: LivePair) => {
      defaultModel = pair.model;
      defaultReasoning = pair.reasoning;
    },
  };
  const bridge = new Bridge(manager as never, hooks);
  return {
    bridge,
    said,
    sent,
    keyboards,
    commands,
    conversations,
    running,
    status,
    tabs,
    hooks,
    emit,
    end,
    state: () => state,
    fail: () => (delivered = false),
    afterSubscribe: (then: () => void) => (subscribed = then),
    ask,
    close,
    prompts,
    returned,
    edits,
    photos,
    photoThreads,
    capture,
    promptPicture,
    pressed,
    lastId: () => messageId,
    /** The owner writes now, after everything the bot sent, unless an earlier message ID is given. */
    tell: (text: string, id = messageId + 1, thread?: number) => {
      messageId = Math.max(messageId, id);
      return bridge.handle(message(text, { id, thread }), state);
    },
    press: (data: string, id = messageId, thread?: number) =>
      bridge.handle(press(data, { messageId: id, thread }), state),
    settle: () => new Promise(resolve => setTimeout(resolve, 0)),
  };
}

describe('a task', () => {
  it('runs in Ask mode in a new background tab, and its answer comes back', async () => {
    const s = setup();
    await s.tell('open example.com');
    expect(s.commands).toMatchObject([
      { type: 'send', tabId: 9, conversationId: null, text: 'open example.com', mode: 'ask' },
    ]);
    expect(s.state()).toMatchObject({ conversationId: 'c1', task: { conversationId: 'c1' } });
    expect(s.bridge.busy).toBe(true);
    s.end('c1', 'done', 'Example Domain');
    await s.settle();
    expect(s.said).toEqual(['Got it, working on it.', 'Example Domain']);
    expect(s.state().task).toBeNull();
    expect(s.bridge.busy).toBe(false);
  });

  it('delivers mid-run step messages as they finish, and keeps the full answer before done’s summary', async () => {
    const s = setup();
    await s.tell('plan a road trip');
    s.emit('c1', {
      type: 'message_end',
      entry: { kind: 'assistant', id: 'a0', text: 'Checking Google Maps…', at: '', tools: [row('navigate', {})] },
    });
    await s.settle();
    // Sent right away while the run is still going on.
    expect(s.bridge.busy).toBe(true);
    expect(s.said).toEqual(['Got it, working on it.', 'Checking Google Maps…']);

    s.emit('c1', {
      type: 'message_end',
      entry: {
        kind: 'assistant',
        id: 'a1',
        text: '| Day | Route |\n| --- | --- |\n| 12/21 | LA -> Joshua Tree |',
        at: '',
        tools: [row('done', {})],
      },
    });
    s.end('c1', 'done', 'Verified all driving times.');
    await s.settle();
    expect(s.said).toEqual([
      'Got it, working on it.',
      'Checking Google Maps…',
      '• 12/21: LA -> Joshua Tree\n\nVerified all driving times.',
    ]);
  });

  it('goes on in the same conversation and tab', async () => {
    const s = setup();
    await s.tell('one');
    s.end('c1', 'done', 'first');
    await s.settle();
    await s.tell('two');
    expect(s.commands.at(-1)).toMatchObject({ type: 'send', tabId: 9, conversationId: 'c1', mode: 'ask' });
    expect(s.hooks.openTab).toHaveBeenCalledTimes(1);
    s.end('c1', 'failed', '', 'No model is chosen.');
    await s.settle();
    expect(s.said.at(-1)).toBe('The task did not finish.\n\nNo model is chosen.');
  });

  it('opens a tab again when the old one is gone, and a conversation when it was deleted', async () => {
    const s = setup();
    await s.tell('one');
    s.end('c1', 'done', 'x');
    s.tabs.delete('c1');
    s.hooks.openTab.mockResolvedValue(10);
    await s.tell('two');
    expect(s.commands.slice(-2)).toMatchObject([
      { type: 'subscribe', tabId: 10, conversationId: 'c1' },
      { type: 'send', tabId: 10, conversationId: 'c1' },
    ]);
    s.end('c1', 'done', 'y');
    s.conversations.delete('c1');
    s.emit('c1', { type: 'snapshot', conversation: null, entries: [], status: 'idle', queue: [], prompts: [] });
    await s.settle();
    expect(s.state().conversationId).toBeNull();
    await s.tell('three');
    expect(s.commands.at(-1)).toMatchObject({ type: 'send', conversationId: null });
  });

  it('reports the run a queued message starts as well', async () => {
    const s = setup();
    await s.tell('one');
    await s.tell('two');
    expect(s.said.at(-1)).toMatch(/pass this on/);
    s.end('c1', 'done', 'first');
    s.emit('c1', { type: 'queue', items: [] });
    s.emit('c1', { type: 'agent_start', runId: 'r2' });
    s.running.add('c1');
    s.end('c1', 'done', 'second');
    await s.settle();
    expect(s.said.slice(-3)).toEqual(['first', '⏳ Working…', 'second']);
    expect(s.state().task).toBeNull();
  });

  it('says nothing about a run started at the computer', async () => {
    const s = setup();
    await s.tell('one');
    s.end('c1', 'done', 'x');
    await s.settle();
    const before = s.said.length;
    s.running.add('c1');
    s.end('c1', 'done', 'private');
    await s.settle();
    expect(s.said).toHaveLength(before);
  });

  it('does not steer a run that was switched to Auto', async () => {
    const s = setup();
    await s.tell('one');
    s.conversations.get('c1')!.mode = 'auto';
    const before = s.commands.length;
    await s.tell('two');
    expect(s.commands).toHaveLength(before);
    expect(s.said.at(-1)).toMatch(/switched to Auto/);
  });

  it('sends the owner to the computer for a step of their own, once', async () => {
    const s = setup();
    await s.tell('one');
    s.ask('handover', { reason: 'pay' });
    s.emit('c1', { type: 'prompt_open', prompt: s.prompts[0] });
    expect(s.said.filter(x => x.includes('at the computer'))).toHaveLength(1);
    await s.press('allow:p1');
    await s.press('skip:p1');
    await s.tell('I paid');
    expect(s.said.at(-1)).toMatch(/waiting for you first/);
    expect(s.commands.some(c => c.type === 'answer')).toBe(false);
  });
});

describe('a write', () => {
  const WRITE = {
    category: 'submit',
    action: 'click',
    target: 'button "Send"',
    site: 'a.com',
    reason: 'r',
    canRemember: true,
  };

  it.each([
    ['allow', 'approve', 'Allowed'],
    ['always', 'approve-remember', 'Allowed'],
    ['deny', 'decline', 'Denied'],
  ])('is decided with the %s button', async (action, answer, outcome) => {
    const s = setup();
    await s.tell('one');
    s.ask('write-card', WRITE);
    const id = s.lastId();
    await s.press(`${action}:p1`);
    await s.settle();
    expect(s.commands.at(-1)).toEqual({ type: 'answer', promptId: 'p1', answer });
    expect(s.edits).toEqual([[id, expect.stringContaining(outcome)]]);
    expect(s.edits[0][1]).toContain('a.com');
    expect(s.pressed).toEqual([undefined]);
    // A second press changes nothing.
    await s.press('allow:p1', id);
    expect(s.commands.filter(c => c.type === 'answer')).toHaveLength(1);
    expect(s.pressed.at(-1)).toBe('No longer open');
  });

  it('is not decided by a message', async () => {
    const s = setup();
    await s.tell('one');
    s.ask('write-card', WRITE);
    await s.tell('yes');
    expect(s.commands.some(c => c.type === 'answer')).toBe(false);
  });

  it.each(['computer', '/stop', '/new'])('loses its buttons when it ends by %s', async how => {
    const s = setup();
    await s.tell('one');
    s.ask('write-card', WRITE);
    if (how === 'computer') s.close('p1', 'approve-remember');
    else await s.tell(how);
    await s.settle();
    const end = how === 'computer' ? 'Allowed' : 'No longer open';
    expect(s.edits).toContainEqual([expect.any(Number), expect.stringMatching(new RegExp(`a\\.com[^]*${end}$`))]);
  });

  it('from before a restart only loses its buttons', async () => {
    const s = setup({ conversationId: 'c1' });
    s.conversations.set('c1', { id: 'c1', mode: 'ask' });
    await s.press('allow:gone', 55);
    expect(s.commands).toEqual([]);
    expect(s.edits).toEqual([[55, 'old card\n\nNo longer open']]);
  });
});

describe('a possible payment', () => {
  const ASK = {
    category: 'pay',
    action: 'click',
    target: 'button "Continue"',
    site: 'a.com',
    reason: 'r',
    unsure: 'w',
  };

  it.each([
    ['go', 'approve', 'Allowed'],
    ['mine', 'handover', 'at the computer'],
    ['stop', 'decline', 'Denied'],
  ])('comes with a picture and is decided with the %s button', async (action, answer, outcome) => {
    const s = setup();
    await s.tell('one');
    s.ask('write-card', ASK);
    await s.settle();
    expect(s.photos).toEqual(['a.com']);
    expect(s.keyboards.at(-1)).toHaveLength(3);
    await s.press(`${action}:p1`);
    await s.settle();
    expect(s.commands.at(-1)).toEqual({ type: 'answer', promptId: 'p1', answer });
    expect(s.edits.at(-1)![1]).toContain(outcome);
  });

  it('comes without a picture when that is turned off, and still asks when there is none', async () => {
    const off = setup({ pictures: false });
    await off.tell('one');
    off.ask('write-card', ASK);
    await off.settle();
    expect(off.promptPicture).not.toHaveBeenCalled();
    expect(off.said.at(-1)).toContain('Continue');
    const none = setup();
    none.promptPicture.mockResolvedValue(null);
    await none.tell('one');
    none.ask('write-card', ASK);
    await none.settle();
    expect(none.photos).toEqual([]);
    expect(none.keyboards.at(-1)).toHaveLength(3);
  });

  it('sends no picture for any other card', async () => {
    const s = setup();
    await s.tell('one');
    s.ask('write-card', { category: 'submit', site: 'a.com' });
    s.ask('handover', { reason: 'pay', site: 'a.com' }, 'c1', 'p2');
    await s.settle();
    expect(s.promptPicture).not.toHaveBeenCalled();
    expect(s.photos).toEqual([]);
  });
});

describe('a question', () => {
  it('is answered with the next message', async () => {
    const s = setup();
    await s.tell('one');
    s.ask('ask-input', { message: 'Which address?' });
    const id = s.lastId();
    expect(s.said.at(-1)).toContain('Which address?');
    await s.tell('the second');
    await s.settle();
    expect(s.commands.at(-1)).toEqual({
      type: 'answer',
      promptId: 'p1',
      answer: { outcome: 'continue', data: 'the second' },
    });
    expect(s.edits).toEqual([[id, expect.stringContaining('Answered')]]);
    await s.tell('and hurry');
    expect(s.commands.at(-1)).toMatchObject({ type: 'send', text: 'and hurry' });
  });

  it('is not answered by a message written before it came', async () => {
    const s = setup();
    await s.tell('one');
    s.ask('ask-input', { message: 'Which address?' });
    await s.tell('also look at shoes', s.lastId() - 1);
    expect(s.commands.at(-1)).toMatchObject({ type: 'send' });
    expect(s.prompts).toHaveLength(1);
  });

  it('can be skipped, and never takes a card number', async () => {
    const s = setup();
    await s.tell('one');
    s.ask('ask-input', { message: 'Which card?' });
    await s.tell('4242 4242 4242 4242');
    expect(s.said.at(-1)).toMatch(/card number/);
    expect(s.prompts).toHaveLength(1);
    await s.press('skip:p1');
    expect(s.commands.at(-1)).toEqual({ type: 'answer', promptId: 'p1', answer: { outcome: 'cancel' } });
  });

  it('knows a card number from other numbers', () => {
    expect(containsCardNumber('my card is 4242 4242 4242 4242 thanks')).toBe(true);
    expect(containsCardNumber('order 4242 4242 4242 4241')).toBe(false);
    expect(containsCardNumber('call 555-1234')).toBe(false);
  });

  it('still waiting after a restart is asked again and can be answered', async () => {
    const s = setup({ conversationId: 'c1', task: { id: 't', conversationId: 'c1' } });
    s.conversations.set('c1', { id: 'c1', mode: 'ask' });
    s.status.set('c1', 'awaiting_user');
    await s.bridge.recover(s.state());
    s.ask('ask-input', { message: 'Which address?' });
    await s.tell('the second');
    expect(s.commands.at(-1)).toMatchObject({ type: 'answer', promptId: 'p1' });
  });
});

const row = (tool: string, args: unknown, target?: string): ToolRow => ({
  toolCallId: tool,
  tool,
  args,
  status: 'done',
  ...(target ? { result: { receipt: { target } } } : {}),
});

describe('progress', () => {
  it('ends in the message that began the task', async () => {
    const s = setup();
    await s.tell('one');
    const id = s.lastId();
    s.emit('c1', { type: 'tool_execution_end', messageId: 'm', row: row('click', {}, '[a1] button «Go»') });
    await s.settle();
    expect(s.state().progress).toBe(id);
    s.end('c1', 'done', 'x');
    await s.settle();
    expect(s.edits).toEqual([[id, '✅ Finished · steps: 1 · 0s\n\n✓ Clicked button «Go»']]);
    expect(s.state().progress).toBeNull();
  });

  it('/status tells the steps, what is open and what waits', async () => {
    const s = setup();
    await s.tell('/status');
    expect(s.said).toEqual(['Nothing is running.']);
    await s.tell('one');
    s.emit('c1', {
      type: 'tool_execution_end',
      messageId: 'm',
      row: row('navigate', { url: 'https://a.com/x?key=1' }),
    });
    await s.tell('two');
    s.emit('c1', { type: 'run_status', status: 'awaiting_user' });
    await s.tell('/status');
    expect(s.said.at(-1)).toBe(
      '✋ Waiting for you… · steps: 1 · 0s\n\n✓ Went to a.com\n\nMessages waiting to be passed on: 1',
    );
  });

  it('/status does not tell the steps of a task started at the computer', async () => {
    const s = setup();
    await s.tell('one');
    s.end('c1', 'done', 'x');
    await s.settle();
    s.running.add('c1');
    s.emit('c1', { type: 'tool_execution_end', messageId: 'm', row: row('navigate', { url: 'https://private.com' }) });
    await s.tell('/status');
    expect(s.said.at(-1)).toMatch(/started at the computer/);
    expect(JSON.stringify([s.said, s.edits])).not.toContain('private.com');
  });

  it('does not stay at "working" after a restart', async () => {
    const task = { id: 't', conversationId: 'c1' };
    for (const owed of [task, null]) {
      const s = setup({ conversationId: 'c1', task: owed, progress: 55 });
      s.conversations.set('c1', { id: 'c1', mode: 'ask' });
      s.status.set('c1', owed ? 'interrupted' : 'done');
      await s.bridge.recover(s.state());
      await s.settle();
      expect(s.edits).toEqual([[55, expect.stringContaining(owed ? 'Interrupted' : 'Finished')]]);
      expect(s.state().progress).toBeNull();
      expect(s.said).toHaveLength(owed ? 1 : 0);
    }
  });
});

describe('/shot', () => {
  it('points to /shot when a task asks for a screenshot in words, and not when the AI only takes one for itself', async () => {
    const s = setup();
    await s.tell('open toney.pro');
    s.emit('c1', { type: 'tool_execution_end', messageId: 'm', row: row('screenshot', {}) });
    s.end('c1', 'done', 'Hero section');
    await s.settle();
    expect(s.said.at(-1)).toBe('Hero section');

    await s.tell('帮我截个图看看');
    s.end('c1', 'done', 'Hero section');
    await s.settle();
    expect(s.said.at(-1)).toMatch(/^Hero section\n\n.*send \/shot\.$/);

    await s.tell('read the heading');
    s.end('c1', 'done', 'About');
    await s.settle();
    expect(s.said.at(-1)).toBe('About');
  });

  it('sends the page once, named by its title and site', async () => {
    const s = setup();
    await s.tell('/shot');
    await s.settle();
    expect(s.said.at(-1)).toMatch(/no page to show/);
    await s.tell('one');
    expect(s.capture).not.toHaveBeenCalled();
    await s.tell('/shot');
    await s.settle();
    expect(s.capture.mock.calls).toEqual([['c1', 9]]);
    expect(s.photos).toEqual(['My page\na.com']);
  });

  it('does not hold up the press that the page waits for', async () => {
    const s = setup();
    await s.tell('one');
    s.ask('write-card', { category: 'submit', site: 'a.com' });
    s.capture.mockImplementationOnce(() => new Promise(() => undefined));
    await s.tell('/shot');
    await s.press('allow:p1');
    expect(s.commands.at(-1)).toMatchObject({ type: 'answer', answer: 'approve' });
  });

  it('says why there is no picture', async () => {
    const s = setup();
    await s.tell('one');
    for (const [shot, words] of [
      [async () => ({ ok: false, why: 'waiting' }), /waiting for an answer/],
      [async () => ({ ok: false, why: 'failed' }), /could not take/],
      [() => Promise.reject(new Error('x')), /could not take/],
    ] as Array<[() => Promise<Capture>, RegExp]>) {
      s.capture.mockImplementationOnce(shot);
      await s.tell('/shot');
      await s.settle();
      expect(s.said.at(-1)).toMatch(words);
    }
    expect(s.photos).toEqual([]);
  });

  it('is refused for a task started at the computer, and for a stranger', async () => {
    const s = setup();
    await s.tell('one');
    s.end('c1', 'done', 'x');
    await s.settle();
    s.running.add('c1');
    await s.tell('/shot');
    await s.bridge.handle(message('/shot', { from: 7 }), s.state());
    await s.settle();
    expect(s.said.at(-1)).toMatch(/started at the computer/);
    expect(s.capture).not.toHaveBeenCalled();
  });
});

describe('commands', () => {
  it('/stop stops the run, and says so once', async () => {
    const s = setup();
    await s.tell('/stop');
    expect(s.said).toEqual(['Nothing is running.']);
    await s.tell('one');
    await s.tell('/stop');
    await s.settle();
    expect(s.commands.at(-1)).toEqual({ type: 'stop', conversationId: 'c1' });
    expect(s.said.filter(x => x === 'Stopped.')).toHaveLength(1);
  });

  it('/new stops the old conversation and starts another', async () => {
    const s = setup();
    await s.tell('one');
    await s.tell('/new');
    expect(s.running.size).toBe(0);
    expect(s.state()).toMatchObject({ conversationId: null, task: null });
    await s.tell('two');
    expect(s.state().conversationId).toBe('c2');
  });

  it('disconnecting stops the task and sends nothing', async () => {
    const s = setup();
    await s.tell('one');
    const before = s.said.length;
    await s.bridge.close(s.state());
    await s.settle();
    expect(s.running.size).toBe(0);
    expect(s.said).toHaveLength(before);
  });
});

describe('after a worker restart', () => {
  const task = { id: 't', conversationId: 'c1' };
  const restarted = () => {
    const s = setup({ conversationId: 'c1', task });
    s.conversations.set('c1', { id: 'c1', mode: 'ask' });
    return s;
  };

  it('tells the owner once that the task was interrupted, whichever comes first', async () => {
    for (const restoredFirst of [true, false]) {
      const s = restarted();
      s.status.set('c1', restoredFirst ? 'interrupted' : 'running');
      await s.bridge.recover(s.state());
      s.emit('c1', { type: 'run_status', status: 'interrupted' });
      await s.settle();
      expect(s.said).toEqual([expect.stringMatching(/interrupted/)]);
      expect(s.state().task).toBeNull();
    }
  });

  it.each([true, false])('names the queued messages that were not passed on (restored first: %s)', async first => {
    const s = restarted();
    const lost = { id: 'q', text: 'and hurry', attachments: [], at: '' };
    s.status.set('c1', 'running');
    if (first) {
      // The restore ends between the bridge's subscription and its look at the run.
      s.afterSubscribe(() => {
        s.status.set('c1', 'interrupted');
        s.returned.push(lost);
      });
      await s.bridge.recover(s.state());
    } else {
      await s.bridge.recover(s.state());
      s.returned.push(lost);
      s.emit('c1', { type: 'run_status', status: 'interrupted' });
    }
    await s.settle();
    expect(s.said).toEqual([expect.stringMatching(/not passed on[^]*and hurry/), expect.stringMatching(/interrupted/)]);
  });

  it('keeps a result that could not be delivered, for the next start', async () => {
    const s = restarted();
    s.fail();
    s.status.set('c1', 'done');
    await s.bridge.recover(s.state());
    await s.settle();
    expect(s.state().task).toEqual(task);
  });

  it('does nothing when nothing was owed', async () => {
    const s = setup({ conversationId: 'c1' });
    await s.bridge.recover(s.state());
    expect([s.said, s.commands]).toEqual([[], []]);
  });
});

describe('threads', () => {
  it('gives each thread its own conversation and tab, and answers inside that thread', async () => {
    const s = setup();
    let nextTab = 9;
    s.hooks.openTab.mockImplementation(async () => nextTab++);

    await s.tell('find flights', undefined, 10);
    await s.tell('check weather', undefined, 20);
    expect(s.commands).toMatchObject([
      { type: 'send', tabId: 9, conversationId: null, text: 'find flights' },
      { type: 'send', tabId: 10, conversationId: null, text: 'check weather' },
    ]);
    expect(s.state().conversationId).toBeNull();
    expect(s.state().threads).toMatchObject({
      '10': { conversationId: 'c1', task: { conversationId: 'c1' } },
      '20': { conversationId: 'c2', task: { conversationId: 'c2' } },
    });

    // A question in thread 10 is not answered by a message in thread 20.
    s.ask('ask-input', { message: 'Which city?' }, 'c1', 'p1');
    await s.tell('tomorrow', undefined, 20);
    expect(s.commands.at(-1)).toMatchObject({ type: 'send', conversationId: 'c2', text: 'tomorrow' });
    expect(s.prompts).toHaveLength(1);

    await s.tell('Tokyo', undefined, 10);
    expect(s.commands.at(-1)).toEqual({
      type: 'answer',
      promptId: 'p1',
      answer: { outcome: 'continue', data: 'Tokyo' },
    });

    // Screenshots and commands stay in their own thread.
    await s.tell('/shot', undefined, 10);
    await s.settle();
    expect(s.capture).toHaveBeenCalledWith('c1', 9);
    expect(s.photoThreads).toEqual([10]);

    await s.tell('/new', undefined, 10);
    expect(s.running.has('c1')).toBe(false);
    expect(s.running.has('c2')).toBe(true);
    expect(s.bridge.busy).toBe(true);
    expect(s.state().threads).not.toHaveProperty('10');

    s.end('c2', 'done', 'Sunny');
    // The queued message in thread 20 still owes its own run and result.
    expect(s.bridge.busy).toBe(true);
    s.emit('c2', { type: 'queue', items: [] });
    s.emit('c2', { type: 'agent_start', runId: 'r2' });
    s.running.add('c2');
    s.end('c2', 'done', 'Rainy');
    await s.settle();
    expect(s.bridge.busy).toBe(false);
    expect(s.sent).toEqual([
      { text: 'Got it, working on it.', threadId: 10 },
      { text: 'Got it, working on it.', threadId: 20 },
      { text: expect.stringContaining('Which city?'), threadId: 10 },
      { text: expect.stringMatching(/pass this on/), threadId: 20 },
      { text: 'New conversation. What should I do?', threadId: 10 },
      { text: 'Sunny', threadId: 20 },
      { text: '⏳ Working…', threadId: 20 },
      { text: 'Rainy', threadId: 20 },
    ]);
  });

  it('recovers unfinished thread tasks after a worker restart, and stops all threads on disconnect', async () => {
    const s = setup({
      threads: {
        '10': { conversationId: 'c1', task: { id: 't1', conversationId: 'c1' }, progress: 55 },
        '20': { conversationId: 'c2', task: { id: 't2', conversationId: 'c2' } },
      },
    });
    s.conversations.set('c1', { id: 'c1', mode: 'ask' });
    s.conversations.set('c2', { id: 'c2', mode: 'ask' });
    s.status.set('c1', 'interrupted');
    s.status.set('c2', 'awaiting_user');
    s.running.add('c2');

    await s.bridge.recover(s.state());
    await s.settle();
    expect(s.edits).toEqual([[55, expect.stringContaining('Interrupted')]]);
    expect(s.sent).toEqual([{ text: expect.stringMatching(/interrupted/), threadId: 10 }]);
    expect(s.state().threads?.['10']).toEqual({ conversationId: 'c1', task: null, progress: null });

    await s.bridge.close(s.state());
    expect(s.running.size).toBe(0);
  });
});

describe('/model', () => {
  const PROVIDERS: ProviderConfig[] = [
    {
      id: 'p1',
      kind: 'anthropic',
      name: 'Anthropic',
      models: [{ name: 'claude-sonnet-4-5' }, { name: 'claude-haiku-4-5', tested: { reasons: false, at: '' } }],
    },
    {
      id: 'p2',
      kind: 'gemini',
      name: 'Google',
      models: [{ name: 'gemini-2.5-pro' }],
    },
  ];

  it('switches the model and reasoning effort by buttons and by query, per thread', async () => {
    const s = setup({}, PROVIDERS);
    await s.tell('/model', undefined, 10);
    await s.settle();
    expect(s.sent.at(-1)?.text).toContain('Model: Anthropic · claude-sonnet-4-5');
    expect(s.sent.at(-1)?.text).toContain('Reasoning effort: Medium');

    const geminiKey = modelKey({ providerId: 'p2', model: 'gemini-2.5-pro' });
    const cardId = s.lastId();
    await s.press(`model:${geminiKey}`, cardId, 10);
    await s.press('effort:high', cardId, 10);
    expect(s.edits.at(-1)?.[1]).toContain('Model: Google · gemini-2.5-pro');
    expect(s.edits.at(-1)?.[1]).toContain('Reasoning effort: High');

    // Starts the thread's first conversation on the chosen model and effort.
    await s.tell('check weather', undefined, 10);
    expect(s.commands.at(-1)).toMatchObject({
      type: 'send',
      model: { providerId: 'p2', model: 'gemini-2.5-pro' },
      reasoning: 'high',
    });

    // Switching on an existing conversation sends `set-model` to the RunManager.
    await s.tell('/model sonnet low', undefined, 10);
    expect(s.commands.at(-1)).toEqual({
      type: 'set-model',
      conversationId: 'c1',
      model: { providerId: 'p1', model: 'claude-sonnet-4-5' },
      reasoning: 'low',
    });
  });
});

it('the tests use the owner the states have', () => expect(stateWith().owner?.id).toBe(OWNER));
