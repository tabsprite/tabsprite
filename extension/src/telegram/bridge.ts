// Between Telegram and the RunManager. The owner's messages become panel commands, as if from one more side panel, and
// the end of their run becomes a message back. Only the paired owner is heard, in a private chat; everyone else is
// dropped without an answer.
import { t } from '@src/ui/i18n';
import type { PanelConnection, RunManager } from '@src/extension/run-manager';
import type { PanelEvent, PanelEventBody } from '@src/ui/protocol';
import type { RunStatus } from '@src/store/types';
import type { TelegramUpdate } from './bot-api';
import { answerOf, hasEnded, promptText, resultText } from './render';
import { isPairing } from './store';
import type { RemoteTask, TelegramState } from './store';

export type Incoming =
  | { kind: 'drop' }
  | { kind: 'pair'; owner: NonNullable<TelegramState['owner']> }
  | { kind: 'command'; name: string }
  | { kind: 'task'; text: string }
  | { kind: 'unsupported' };

/** What an update is: the owner check comes first, and nothing else about a stranger's message is looked at. */
export function readUpdate(update: TelegramUpdate, state: TelegramState, now = Date.now()): Incoming {
  const message = update.message;
  const from = message?.from;
  if (!message || !from || from.is_bot || message.chat.type !== 'private' || message.chat.id !== from.id)
    return { kind: 'drop' };
  const text = message.text?.trim() ?? '';
  if (!state.owner) {
    if (!isPairing(state, now) || text !== `/start ${state.pairing!.code}`) return { kind: 'drop' };
    return { kind: 'pair', owner: { id: from.id, name: [from.first_name, from.last_name].filter(Boolean).join(' ') } };
  }
  if (from.id !== state.owner.id) return { kind: 'drop' };
  if (!text) return { kind: 'unsupported' };
  const command = /^\/([a-z_]+)(?:@\w+)?(?:\s|$)/i.exec(text);
  return command ? { kind: 'command', name: command[1].toLowerCase() } : { kind: 'task', text };
}

export interface BridgeHooks {
  /** Sends the owner a message. False when it could not be delivered. */
  say(text: string): Promise<boolean>;
  update(change: (state: TelegramState) => TelegramState): Promise<void>;
  /** Opens an empty tab in the background for a conversation that has none. */
  openTab(): Promise<number>;
}

type Manager = Pick<RunManager, 'handle' | 'snapshot' | 'isRunning'> & { scope: Pick<RunManager['scope'], 'tabsOf'> };
type Snapshot = Extract<PanelEventBody, { type: 'snapshot' }>;

export class Bridge {
  /** The bridge's side panel. It is in no tab's view, so it is not among the RunManager's open panels. */
  readonly #connection: PanelConnection = {
    tabId: null,
    conversationId: null,
    sink: event => this.#onEvent(event),
  };
  #task: RemoteTask | null = null;
  /** The agent's last words in the run going on. */
  #answer = '';
  /** Messages waiting for the run to take them. */
  #queued = 0;
  /** A message is on its way to the RunManager, so a run that ends now is not the one it belongs to. */
  #sending = false;
  /** The RunManager refused the command being handled. */
  #refused = false;
  readonly #announced = new Set<string>();

  constructor(
    readonly manager: Manager,
    readonly hooks: BridgeHooks,
  ) {}

  /** Whether the owner still waits for a result. */
  get busy(): boolean {
    return this.#task !== null;
  }

  async handle(update: TelegramUpdate, state: TelegramState): Promise<void> {
    const incoming = readUpdate(update, state);
    switch (incoming.kind) {
      case 'drop':
        return;
      case 'pair':
        await this.hooks.update(s => ({ ...s, owner: incoming.owner, pairing: null }));
        this.#say(t('telegram.paired'));
        return;
      case 'unsupported':
        this.#say(t('telegram.textOnly'));
        return;
      case 'command':
        return this.#command(incoming.name, state);
      case 'task':
        return this.#run(incoming.text, state);
    }
  }

  /**
   * Worker start: a message that had no result yet is followed again. A run the worker was killed in is marked as
   * interrupted by the RunManager's restore, before or after this.
   */
  async recover(state: TelegramState): Promise<void> {
    const task = state.task;
    if (!task || this.#task) return;
    this.#task = task;
    const conversationId = task.conversationId;
    if (!conversationId) return this.#report('interrupted');
    const tabId = (await this.manager.scope.tabsOf(conversationId))[0] ?? -1;
    await this.manager.handle(this.#connection, { type: 'subscribe', tabId, conversationId });
    const snapshot = await this.#snapshot(conversationId);
    if (this.#task !== task) return;
    if (!snapshot) return this.#report('interrupted');
    this.#answer = answerOf(snapshot.entries);
    if (hasEnded(snapshot.status)) return this.#report(snapshot.status, snapshot.reason);
    for (const prompt of snapshot.prompts) this.#onEvent({ type: 'prompt_open', prompt, seq: 0, conversationId });
  }

  /** The bot is disconnected: its task stops, and nothing more is sent. */
  async close(state: TelegramState): Promise<void> {
    const working = this.#task !== null;
    this.#leave();
    if (working && state.conversationId)
      await this.manager.handle(this.#connection, { type: 'stop', conversationId: state.conversationId });
  }

  async #command(name: string, state: TelegramState): Promise<void> {
    const conversationId = state.conversationId;
    const running = !!conversationId && this.manager.isRunning(conversationId);
    if (name === 'stop') {
      // A run that goes on reports its own end; a card left from before a restart has no run to do so.
      const waiting = this.#task !== null;
      if (conversationId && (running || waiting))
        await this.manager.handle(this.#connection, { type: 'stop', conversationId });
      if (running && waiting) return;
      await this.#finish();
      this.#say(running || waiting ? t('telegram.stopped') : t('telegram.nothingRunning'));
    } else if (name === 'new') {
      // The old conversation can no longer be reached from the phone, so it does not go on alone.
      this.#leave();
      if (running) await this.manager.handle(this.#connection, { type: 'stop', conversationId });
      await this.hooks.update(s => ({ ...s, conversationId: null, task: null }));
      this.#say(t('telegram.newChat'));
    } else {
      this.#say(t('telegram.help'));
    }
  }

  async #run(text: string, state: TelegramState): Promise<void> {
    const snapshot = state.conversationId ? await this.#snapshot(state.conversationId) : null;
    const conversationId = snapshot?.conversation?.id ?? null;
    const running = !!conversationId && this.manager.isRunning(conversationId);
    // Someone at the computer switched this conversation to Auto. A remote message must not steer an Auto run.
    if (running && snapshot?.conversation?.mode !== 'ask') {
      this.#say(t('telegram.autoMode'));
      return;
    }
    const tabId =
      (conversationId && (await this.manager.scope.tabsOf(conversationId))[0]) || (await this.hooks.openTab());
    if (conversationId) {
      const { conversationId: shown, tabId: shownIn, unsubscribe } = this.#connection;
      if (shown !== conversationId || shownIn !== tabId || !unsubscribe)
        await this.manager.handle(this.#connection, { type: 'subscribe', tabId, conversationId });
    } else {
      this.#leave();
    }
    const task: RemoteTask = { id: crypto.randomUUID(), conversationId };
    this.#task = task;
    this.#refused = false;
    await this.hooks.update(s => ({ ...s, task }));
    this.#sending = true;
    try {
      await this.manager.handle(this.#connection, {
        type: 'send',
        tabId,
        conversationId,
        text,
        attachments: [],
        context: [],
        // Always Ask. Telegram has no way to change it.
        mode: 'ask',
        // The conversation's own model, or the default one.
        model: null,
        reasoning: 'medium',
      });
    } catch (error) {
      await this.#finish();
      throw error;
    } finally {
      this.#sending = false;
    }
    if (this.#refused) return this.#finish();
    const now = this.#connection.conversationId;
    await this.hooks.update(s => ({
      ...s,
      conversationId: now,
      task: s.task?.id === task.id ? { ...task, conversationId: now } : s.task,
    }));
    // It may have ended already, with no model to run on for example.
    if (this.#task !== task) return;
    this.#say(
      t(!running ? 'telegram.started' : snapshot?.prompts.length ? 'telegram.queuedWaiting' : 'telegram.queued'),
    );
  }

  #onEvent(event: PanelEvent): void {
    if (event.type === 'error') {
      this.#refused = true;
      // The RunManager's errors are catalogue keys or plain sentences; `t` gives back what it does not know.
      this.#say(t(event.message as Parameters<typeof t>[0]));
      return;
    }
    if (!event.conversationId || event.conversationId !== this.#connection.conversationId) return;
    switch (event.type) {
      case 'agent_start':
        this.#answer = '';
        return;
      case 'message_end':
        // What was said before a new message does not answer it, also when its run fails before it starts.
        if (event.entry.kind === 'user') this.#answer = '';
        if (event.entry.kind === 'assistant' && event.entry.text.trim()) this.#answer = event.entry.text.trim();
        return;
      case 'queue':
        this.#queued = event.items.length;
        if (event.returned?.length && this.#task)
          this.#say(t('telegram.notSent', { messages: event.returned.map(m => m.text).join('\n') }));
        return;
      case 'prompt_open':
        if (!this.#task || this.#announced.has(event.prompt.id)) return;
        this.#announced.add(event.prompt.id);
        this.#say(promptText(event.prompt));
        return;
      case 'run_status':
        if (hasEnded(event.status)) void this.#report(event.status, event.reason);
        return;
      case 'snapshot':
        // Deleted at the computer.
        if (!event.conversation) {
          this.#leave();
          void this.hooks.update(s => ({ ...s, conversationId: null, task: null }));
        }
        return;
    }
  }

  /** Tells the owner how the run ended. The stored task goes only once Telegram has the message. */
  async #report(status: RunStatus, reason?: string): Promise<void> {
    const task = this.#task;
    // A run started at the computer is not reported.
    if (!task) return;
    // A message still in the queue starts the next run, which has a result of its own.
    const more = this.#queued > 0 || this.#sending;
    if (!more) this.#task = null;
    const delivered = await this.hooks.say(resultText(status, reason, this.#answer));
    if (delivered && !more) await this.#clearStored(task);
  }

  /** Nothing is owed to the owner any more. */
  async #finish(): Promise<void> {
    const task = this.#task;
    this.#task = null;
    if (task) await this.#clearStored(task);
  }

  #clearStored(task: RemoteTask): Promise<void> {
    return this.hooks.update(s => (s.task?.id === task.id ? { ...s, task: null } : s));
  }

  /** Stops following the conversation. */
  #leave(): void {
    this.#connection.unsubscribe?.();
    this.#connection.unsubscribe = undefined;
    this.#connection.conversationId = null;
    this.#connection.tabId = null;
    this.#task = null;
    this.#answer = '';
    this.#queued = 0;
  }

  async #snapshot(conversationId: string): Promise<Snapshot | null> {
    const snapshot = (await this.manager.snapshot(conversationId)) as Snapshot;
    return snapshot.conversation ? snapshot : null;
  }

  #say(text: string): void {
    void this.hooks.say(text);
  }
}
