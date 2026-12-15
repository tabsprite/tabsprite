import { describe, expect, it, vi } from 'vitest';
import type { PanelConnection } from '@src/extension/run-manager';
import { Journal } from '@src/extension/journal';
import type { PanelCommand, PanelEventBody } from '@src/ui/protocol';
import type { Conversation, RunStatus } from '@src/store/types';
import { Bridge, readUpdate } from '../bridge';
import type { TelegramState } from '../store';
import { OWNER, message, stateWith } from './fakes';

describe('who is heard', () => {
  const paired = stateWith();

  it("takes the owner's private messages", () => {
    expect(readUpdate(message(' buy milk '), paired)).toEqual({ kind: 'task', text: 'buy milk' });
    expect(readUpdate(message('/Stop@my_bot now'), paired)).toEqual({ kind: 'command', name: 'stop' });
    expect(readUpdate(message(undefined), paired)).toEqual({ kind: 'unsupported' });
  });

  it('drops everyone else, groups, and other kinds of updates', () => {
    expect(readUpdate(message('hi', { from: 7 }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('hi', { chat: -100, type: 'group' }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('hi', { chat: 7 }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate(message('hi', { bot: true }), paired)).toEqual({ kind: 'drop' });
    expect(readUpdate({ update_id: 1 }, paired)).toEqual({ kind: 'drop' });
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
function setup(initial: Partial<TelegramState> = {}) {
  let state = stateWith(initial);
  const said: string[] = [];
  const commands: PanelCommand[] = [];
  const journal = new Journal();
  const running = new Set<string>();
  const conversations = new Map<string, Pick<Conversation, 'id' | 'mode'>>();
  const status = new Map<string, RunStatus>();
  const tabs = new Map<string, number[]>();
  let delivered = true;
  const manager = {
    isRunning: (id: string) => running.has(id),
    scope: { tabsOf: async (id: string) => tabs.get(id) ?? [] },
    snapshot: async (id: string) =>
      ({
        type: 'snapshot',
        conversation: conversations.get(id) ?? null,
        entries: [],
        status: status.get(id) ?? 'idle',
        queue: [],
        prompts: [],
      }) as unknown as PanelEventBody,
    handle: async (connection: PanelConnection, command: PanelCommand) => {
      commands.push(command);
      const follow = (id: string) => {
        connection.unsubscribe?.();
        connection.conversationId = id;
        connection.unsubscribe = journal.subscribe(id, connection.sink);
      };
      if (command.type === 'subscribe') {
        connection.tabId = command.tabId;
        follow(command.conversationId!);
      } else if (command.type === 'send') {
        const id = command.conversationId ?? `c${conversations.size + 1}`;
        if (!command.conversationId) {
          conversations.set(id, { id, mode: command.mode });
          tabs.set(id, [command.tabId]);
          connection.tabId = command.tabId;
          follow(id);
        }
        if (running.has(id)) emit(id, { type: 'queue', items: [{ id: 'q', text: command.text }] as never });
        else {
          running.add(id);
          emit(id, { type: 'message_end', entry: { kind: 'user', id: 'u', text: command.text, at: '' } });
          emit(id, { type: 'run_status', status: 'running' });
        }
      } else if (command.type === 'stop') {
        end(command.conversationId, 'stopped');
      }
    },
  };
  const emit = (id: string, body: PanelEventBody) => journal.emit(id, body);
  const end = (id: string, how: RunStatus, text = '', reason?: string) => {
    if (text) emit(id, { type: 'message_end', entry: { kind: 'assistant', id: 'a', text, at: '', tools: [] } });
    if (running.has(id)) emit(id, { type: 'run_status', status: how, reason });
    running.delete(id);
  };
  const hooks = {
    say: async (text: string) => {
      said.push(text);
      return delivered;
    },
    update: async (change: (s: TelegramState) => TelegramState) => void (state = change(state)),
    openTab: vi.fn(async () => 9),
  };
  const bridge = new Bridge(manager as never, hooks);
  return {
    bridge,
    said,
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
    tell: (text: string) => bridge.handle(message(text), state),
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
    expect(s.said.slice(-2)).toEqual(['first', 'second']);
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

  it('sends the owner to the computer for a card, once', async () => {
    const s = setup();
    await s.tell('one');
    const prompt = {
      id: 'p',
      kind: 'write-card',
      conversationId: 'c1',
      data: { site: 'a.com' },
      openedAt: '',
    } as const;
    s.emit('c1', { type: 'prompt_open', prompt });
    s.emit('c1', { type: 'prompt_open', prompt });
    expect(s.said.filter(x => x.includes('a.com'))).toHaveLength(1);
    expect(s.commands.some(c => c.type === 'answer')).toBe(false);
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

it('the tests use the owner the states have', () => expect(stateWith().owner?.id).toBe(OWNER));
