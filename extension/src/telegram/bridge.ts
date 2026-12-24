// Between Telegram and the RunManager. The owner's messages become panel commands, as if from one more side panel, and
// the end of their run becomes a message back. Only the paired owner is heard, in a private chat; everyone else is
// dropped without an answer.
import { t } from '@src/ui/i18n';
import type { PanelConnection, RunManager } from '@src/extension/run-manager';
import type { ProviderConfig, Settings } from '@src/store/settings';
import type { DisplayEntry, OpenPrompt, PanelEvent, PanelEventBody } from '@src/ui/protocol';
import type { LivePair, RunStatus } from '@src/store/types';
import type { Button, Keyboard, TelegramUpdate } from './bot-api';
import { fromMarkdown } from './markdown';
import type { Formatted } from './markdown';
import { applyModelPress, currentPair, modelCard, readModelPress, resolveModelCommand } from './model';
import type { ModelPress } from './model';
import { Progress } from './progress';
import {
  answerFor,
  answerOf,
  asksForScreenshot,
  cardMessage,
  closedCard,
  hasEnded,
  hostOf,
  isMidStep,
  isUnsure,
  lastTab,
  plain,
  readButton,
  resultText,
  rowsSince,
} from './render';
import type { Action } from './render';
import { isPairing, threadOf, withThread } from './store';
import type { RemoteTask, TelegramState, ThreadState } from './store';

export type Incoming =
  | { kind: 'drop' }
  | { kind: 'pair'; owner: NonNullable<TelegramState['owner']>; threadId?: number }
  | { kind: 'command'; name: string; args?: string; threadId?: number }
  | { kind: 'task'; text: string; messageId: number; threadId?: number }
  | {
      kind: 'press';
      pressId: string;
      action: Action;
      promptId: string;
      messageId: number;
      text: string;
      threadId?: number;
    }
  | { kind: 'model-press'; pressId: string; press: ModelPress; messageId: number; threadId?: number }
  | { kind: 'unsupported'; threadId?: number };

/**
 * What a user can send besides text. Anything else without text is a service message, such as the `forum_topic_created`
 * that comes when the owner opens a new thread, and gets no answer.
 */
const CONTENT = [
  'photo',
  'video',
  'video_note',
  'animation',
  'audio',
  'voice',
  'document',
  'sticker',
  'contact',
  'location',
  'venue',
  'poll',
  'dice',
  'story',
  'paid_media',
  'checklist',
];

/** What an update is: the owner check comes first, and nothing else about a stranger's message is looked at. */
export function readUpdate(update: TelegramUpdate, state: TelegramState, now = Date.now()): Incoming {
  const press = update.callback_query;
  // A pressed button's message is the bot's own, so its sender is the one who pressed.
  const message = press ? press.message : update.message;
  const from = press ? press.from : message?.from;
  if (!message || !from || from.is_bot || message.chat.type !== 'private' || message.chat.id !== from.id)
    return { kind: 'drop' };
  const text = message.text?.trim() ?? '';
  if (!state.owner) {
    if (!isPairing(state, now) || text !== `/start ${state.pairing!.code}`) return { kind: 'drop' };
    const thread = message.message_thread_id !== undefined ? { threadId: message.message_thread_id } : {};
    return {
      kind: 'pair',
      owner: { id: from.id, name: [from.first_name, from.last_name].filter(Boolean).join(' ') },
      ...thread,
    };
  }
  if (from.id !== state.owner.id) return { kind: 'drop' };
  const thread = message.message_thread_id !== undefined ? { threadId: message.message_thread_id } : {};
  if (press) {
    const button = readButton(press.data);
    if (button) return { kind: 'press', pressId: press.id, ...button, messageId: message.message_id, text, ...thread };
    const model = readModelPress(press.data);
    return model
      ? { kind: 'model-press', pressId: press.id, press: model, messageId: message.message_id, ...thread }
      : { kind: 'drop' };
  }
  if (!text) return CONTENT.some(key => key in message) ? { kind: 'unsupported', ...thread } : { kind: 'drop' };
  const command = /^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
  if (command) {
    const name = command[1].toLowerCase();
    const args = name === 'model' ? command[2]?.trim() : undefined;
    return { kind: 'command', name, ...(args ? { args } : {}), ...thread };
  }
  return { kind: 'task', text, messageId: message.message_id, ...thread };
}

export interface BridgeHooks {
  /** Sends the owner a message, with buttons under it. Its ID, or null when it could not be delivered. */
  say(text: string | Formatted, buttons?: Keyboard, threadId?: number): Promise<number | null>;
  /** Replaces a sent message, and replaces or removes its buttons. */
  edit(messageId: number, text: string, buttons?: Keyboard): Promise<void>;
  /** Sends the owner a picture. Whether it was delivered. */
  photo(image: Blob, caption: string, threadId?: number): Promise<boolean>;
  /** Whether a question about a possible payment or access grant comes with a picture of the page. */
  pictures(): Promise<boolean>;
  /** Tells Telegram that a pressed button was handled, with a short note. */
  answerPress(pressId: string, note?: string): Promise<void>;
  update(change: (state: TelegramState) => TelegramState): Promise<void>;
  /** Opens an empty tab in the background for a conversation that has none. */
  openTab(): Promise<number>;
  /** Reads the configured providers and default model settings for `/model`. */
  models?(): Promise<{ providers: ProviderConfig[]; settings: Pick<Settings, 'defaultModel' | 'reasoning'> }>;
  /** Updates the default model and effort when `/model` is used before a conversation exists. */
  setDefaultModel?(pair: LivePair): Promise<void>;
}

/** Whether a text holds a card number (13 to 19 digits that pass the check sum), as the side panel checks it. */
export function containsCardNumber(text: string): boolean {
  return [...text.matchAll(/(?:\d[ -]?){13,19}/g)].some(([match]) => {
    const digits = match.replace(/\D/g, '');
    const sum = [...digits].reverse().reduce((n, c, i) => {
      const d = Number(c) * (i % 2 ? 2 : 1);
      return n + (d > 9 ? d - 9 : d);
    }, 0);
    return sum % 10 === 0;
  });
}

type Manager = Pick<RunManager, 'handle' | 'snapshot' | 'isRunning' | 'capture' | 'promptPicture'> & {
  scope: Pick<RunManager['scope'], 'tabsOf'>;
};
type Snapshot = Extract<PanelEventBody, { type: 'snapshot' }>;

/** One Telegram thread (or the chat outside threads, when `threadId` is undefined) and the conversation it follows. */
class Lane {
  /** The lane's side panel. It is in no tab's view, so it is not among the RunManager's open panels. */
  readonly #connection: PanelConnection = {
    tabId: null,
    conversationId: null,
    sink: event => this.#onEvent(event),
  };
  #task: RemoteTask | null = null;
  /** The agent's replies in the run going on. */
  #entries: DisplayEntry[] = [];
  /** Whether the run was asked for a screenshot in words rather than with `/shot`. */
  #shot = false;
  /** Messages waiting for the run to take them. */
  #queued = 0;
  /** A message is on its way to the RunManager, so a run that ends now is not the one it belongs to. */
  #sending = false;
  /** The RunManager refused the command being handled. */
  #refused = false;
  /** What the run going on has done, and the message that says so. */
  #progress: Progress | null = null;
  /** The open cards the owner was told about: each one's message. */
  readonly #cards = new Map<string, { text: string; buttons: Button[]; sent: Promise<number | null> }>();

  constructor(
    readonly manager: Manager,
    readonly hooks: BridgeHooks,
    readonly threadId?: number,
  ) {}

  get busy(): boolean {
    return this.#task !== null;
  }

  hasCard(promptId: string): boolean {
    return this.#cards.has(promptId);
  }

  async recover(state: ThreadState): Promise<void> {
    const task = state.task;
    if (this.#task) return;
    const progress = this.#newProgress(state.progress);
    if (!task) {
      // The result was delivered, but the worker stopped before this message said so.
      if (!state.progress) return;
      const status = state.conversationId && (await this.#snapshot(state.conversationId))?.status;
      return progress.finish(status && hasEnded(status) ? status : 'interrupted');
    }
    this.#task = task;
    this.#progress = progress;
    const conversationId = task.conversationId;
    if (!conversationId) return this.#report('interrupted');
    // Read before the run's end can be heard, so the message that tells it has the steps.
    const before = await this.#snapshot(conversationId);
    if (before) progress.load(rowsSince(before.entries, before.startedAt), before.status, before.startedAt);
    const tabId = (await this.manager.scope.tabsOf(conversationId))[0] ?? -1;
    await this.manager.handle(this.#connection, { type: 'subscribe', tabId, conversationId });
    const snapshot = await this.#snapshot(conversationId);
    if (this.#task !== task) return;
    if (!snapshot) return this.#report('interrupted');
    this.#entries = snapshot.entries;
    const asked = snapshot.entries.findLast(e => e.kind === 'user');
    this.#shot = asked?.kind === 'user' && asksForScreenshot(asked.text);
    if (snapshot.status === 'interrupted') return this.#interrupted();
    if (hasEnded(snapshot.status)) return this.#report(snapshot.status, snapshot.reason);
    for (const prompt of snapshot.prompts) this.#onEvent({ type: 'prompt_open', prompt, seq: 0, conversationId });
  }

  async close(state: ThreadState): Promise<void> {
    const working = this.#task !== null;
    this.#leave();
    if (working && state.conversationId)
      await this.manager.handle(this.#connection, { type: 'stop', conversationId: state.conversationId });
  }

  async command(name: string, state: ThreadState, args?: string): Promise<void> {
    const conversationId = state.conversationId;
    const running = !!conversationId && this.manager.isRunning(conversationId);
    if (name === 'stop') {
      // A run that goes on reports its own end; a card left from before a restart has no run to do so.
      const waiting = this.#task !== null;
      if (conversationId && (running || waiting))
        await this.manager.handle(this.#connection, { type: 'stop', conversationId });
      if (running && waiting) return;
      await this.#finish();
      void this.#progress?.finish('stopped');
      this.#say(running || waiting ? t('telegram.stopped') : t('telegram.nothingRunning'));
    } else if (name === 'new') {
      // The old conversation can no longer be reached from this thread, so it does not go on alone.
      this.#leave();
      if (running) await this.manager.handle(this.#connection, { type: 'stop', conversationId });
      await this.#update(s => ({ ...s, conversationId: null, task: null, pair: null }));
      this.#say(t('telegram.newChat'));
    } else if (name === 'shot') {
      // What was started at the computer stays there.
      if (running && !this.#task) this.#say(t('telegram.status.computer'));
      // Not waited for: the page can be busy until the owner presses a button, and that press comes after this.
      else void this.#shoot(conversationId);
    } else if (name === 'model') {
      await this.#model(state, args);
    } else if (name === 'status') {
      if (this.#task && this.#progress) {
        const queued = this.#queued ? `\n\n${t('telegram.status.queued', { count: this.#queued })}` : '';
        this.#say(this.#progress.text() + queued);
      } else {
        // What was started at the computer stays there.
        this.#say(t(running ? 'telegram.status.computer' : 'telegram.nothingRunning'));
      }
    } else {
      this.#say(t('telegram.help'));
    }
  }

  async #model(state: ThreadState, args?: string): Promise<void> {
    const { providers, settings } = (await this.hooks.models?.()) ?? {
      providers: [],
      settings: { defaultModel: null, reasoning: 'medium' as const },
    };
    const snapshot = state.conversationId ? await this.#snapshot(state.conversationId) : null;
    const conversationId = snapshot?.conversation?.id ?? null;
    const running = !!conversationId && this.manager.isRunning(conversationId);
    const live = snapshot?.live ?? (!conversationId ? state.pair : undefined);
    const { changed, card } = resolveModelCommand(providers, settings, live, args, running);
    if (changed) await this.#applyPair(conversationId, changed.pair);
    const text = changed ? `${t('telegram.model.switched', { model: changed.label })}\n\n${card.text}` : card.text;
    void this.#deliver(text, card.buttons);
  }

  async modelPress(press: Extract<Incoming, { kind: 'model-press' }>, state: ThreadState): Promise<void> {
    const { providers, settings } = (await this.hooks.models?.()) ?? {
      providers: [],
      settings: { defaultModel: null, reasoning: 'medium' as const },
    };
    const snapshot = state.conversationId ? await this.#snapshot(state.conversationId) : null;
    const conversationId = snapshot?.conversation?.id ?? null;
    const running = !!conversationId && this.manager.isRunning(conversationId);
    const live = snapshot?.live ?? (!conversationId ? state.pair : undefined);
    const before = currentPair(providers, settings, live);
    const applied = applyModelPress(providers, settings, live, press.press);
    if (!applied) {
      await this.hooks.answerPress(press.pressId, t('telegram.card.gone'));
      return;
    }
    const unchanged =
      before?.model.providerId === applied.pair.model.providerId &&
      before.model.model === applied.pair.model.model &&
      before.reasoning === applied.pair.reasoning;
    await this.#applyPair(conversationId, applied.pair);
    if (!unchanged) {
      const card = modelCard(providers, settings, applied.pair, running);
      await this.hooks.edit(press.messageId, card.text, card.buttons);
    }
    await this.hooks.answerPress(press.pressId, t('telegram.model.switched', { model: applied.label }));
  }

  async #applyPair(conversationId: string | null, pair: LivePair): Promise<void> {
    if (conversationId) {
      await this.manager.handle(this.#connection, {
        type: 'set-model',
        conversationId,
        model: pair.model,
        reasoning: pair.reasoning,
      });
      return;
    }
    await this.#update(s => ({ ...s, pair }));
    await this.hooks.setDefaultModel?.(pair);
  }

  /** Sends a picture of the conversation's page. Only `/shot` asks for one. */
  async #shoot(conversationId: string | null): Promise<void> {
    try {
      const snapshot = conversationId ? await this.#snapshot(conversationId) : null;
      const tabId = snapshot && lastTab(snapshot.entries, await this.manager.scope.tabsOf(conversationId!));
      if (!conversationId || !tabId) return this.#say(t('telegram.shot.none'));
      const shot = await this.manager.capture(conversationId, tabId);
      if (!shot.ok) return this.#say(t(`telegram.shot.${shot.why}`));
      const caption = [plain(shot.title, 200), hostOf(shot.url)].filter(Boolean).join('\n');
      if (!(await this.hooks.photo(shot.image, caption, this.threadId))) this.#say(t('telegram.shot.failed'));
    } catch (error) {
      console.error('[telegram] screenshot failed', error);
      this.#say(t('telegram.shot.failed'));
    }
  }

  /** A button is worth something only while its card is open, and only the answers that card offers here. */
  async press(press: Extract<Incoming, { kind: 'press' }>, state: ThreadState): Promise<void> {
    const snapshot = state.conversationId ? await this.#snapshot(state.conversationId) : null;
    const prompt = snapshot?.prompts.find(p => p.id === press.promptId);
    const answer = prompt && answerFor(press.action, prompt);
    if (answer === undefined) {
      await this.hooks.answerPress(press.pressId, t('telegram.card.gone'));
      // A card from before a restart: nothing else takes its buttons away.
      if (!this.#cards.has(press.promptId) && press.text)
        await this.hooks.edit(press.messageId, closedCard(press.text, 'gone'));
      return;
    }
    await this.manager.handle(this.#connection, { type: 'answer', promptId: press.promptId, answer });
    await this.hooks.answerPress(press.pressId);
  }

  /**
   * Gives a message to the question that waits for one, if it was written after the question came: message IDs in a
   * chat go up, so one written before it is not mistaken for the answer. Returns whether it was taken.
   */
  async #answerQuestion(text: string, messageId: number, snapshot: Snapshot): Promise<boolean> {
    const question = snapshot.prompts.findLast(p => p.kind === 'ask-input' && this.#cards.has(p.id));
    const asked = question && (await this.#cards.get(question.id)?.sent);
    if (!question || !asked || messageId < asked) return false;
    if (containsCardNumber(text)) this.#say(t('telegram.cardNumber'));
    else
      await this.manager.handle(this.#connection, {
        type: 'answer',
        promptId: question.id,
        answer: { outcome: 'continue', data: text },
      });
    return true;
  }

  async run(text: string, messageId: number, state: ThreadState): Promise<void> {
    const snapshot = state.conversationId ? await this.#snapshot(state.conversationId) : null;
    const conversationId = snapshot?.conversation?.id ?? null;
    const running = !!conversationId && this.manager.isRunning(conversationId);
    // Someone at the computer switched this conversation to Auto. A remote message must not steer an Auto run.
    if (running && snapshot?.conversation?.mode !== 'ask') {
      this.#say(t('telegram.autoMode'));
      return;
    }
    if (snapshot && (await this.#answerQuestion(text, messageId, snapshot))) return;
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
    if (!running || !this.#progress || this.#progress.ended) this.#progress = this.#newProgress();
    const progress = this.#progress;
    this.#refused = false;
    await this.#update(s => ({ ...s, task }));
    const draft = !conversationId ? state.pair : null;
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
        // The thread's chosen draft model, else the conversation's own model or the default one.
        model: draft?.model ?? null,
        reasoning: draft?.reasoning ?? 'medium',
      });
    } catch (error) {
      await this.#finish();
      throw error;
    } finally {
      this.#sending = false;
    }
    if (this.#refused) return this.#finish();
    const now = this.#connection.conversationId;
    await this.#update(s => ({
      ...s,
      conversationId: now,
      pair: null,
      task: s.task?.id === task.id ? { ...task, conversationId: now } : s.task,
    }));
    // It may have ended already, with no model to run on for example.
    if (this.#task !== task) return;
    if (!running) progress.show(t('telegram.started'));
    else this.#say(t(snapshot?.prompts.length ? 'telegram.queuedWaiting' : 'telegram.queued'));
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
        this.#entries = [];
        // A queued message began a run of its own.
        if (this.#task && this.#progress?.ended) {
          this.#progress = this.#newProgress();
          this.#progress.show();
        }
        return;
      case 'tool_execution_end':
        this.#progress?.step(event.row);
        return;
      case 'message_end':
        // What was said before a new message does not answer it, also when its run fails before it starts.
        if (event.entry.kind === 'user') {
          this.#entries = [];
          this.#shot ||= asksForScreenshot(event.entry.text);
        }
        if (event.entry.kind === 'assistant') {
          this.#entries.push(event.entry);
          if (this.#task && isMidStep(event.entry) && event.entry.text.trim())
            void this.#deliver(fromMarkdown(event.entry.text.trim()));
        }
        return;
      case 'queue':
        this.#queued = event.items.length;
        if (event.returned?.length && this.#task)
          this.#say(t('telegram.notSent', { messages: event.returned.map(m => m.text).join('\n') }));
        return;
      case 'prompt_open':
        if (this.#task && !this.#cards.has(event.prompt.id)) {
          const card = cardMessage(event.prompt);
          this.#cards.set(event.prompt.id, { ...card, sent: this.#ask(event.prompt, card) });
        }
        return;
      case 'prompt_closed':
        void this.#closeCard(event.id, event.outcome);
        return;
      case 'run_status':
        if (event.status === 'interrupted') void this.#interrupted();
        else if (hasEnded(event.status)) void this.#report(event.status, event.reason);
        else this.#progress?.status(event.status);
        return;
      case 'snapshot':
        // Deleted at the computer.
        if (!event.conversation) {
          this.#leave();
          void this.#update(s => ({ ...s, conversationId: null, task: null }));
        }
        return;
    }
  }

  /**
   * The worker was killed during the run. Messages that waited for it are handed back to a panel that subscribes after
   * the restore, so the bridge does, and the owner hears which ones were not passed on.
   */
  async #interrupted(): Promise<void> {
    const { tabId, conversationId } = this.#connection;
    if (this.#task && conversationId)
      await this.manager
        .handle(this.#connection, { type: 'subscribe', tabId: tabId ?? -1, conversationId })
        .catch(error => console.error('[telegram] queued messages not read', error));
    await this.#report('interrupted');
  }

  /** Sends a card. The picture for an unsure step goes before it, so the buttons are the last thing in the chat. */
  async #ask(prompt: OpenPrompt, card: { text: string; buttons: Button[] }): Promise<number | null> {
    if (isUnsure(prompt) && (await this.hooks.pictures())) {
      const picture = await this.manager.promptPicture(prompt.id);
      if (picture) await this.hooks.photo(picture, plain(prompt.data.site, 200), this.threadId);
      // Answered at the computer meanwhile.
      if (!this.#cards.has(prompt.id)) return null;
    }
    return this.#deliver(card.text, card.buttons);
  }

  /** The card was answered, here or at the computer, or withdrawn: its message says so and loses its buttons. */
  async #closeCard(promptId: string, outcome: string): Promise<void> {
    const card = this.#cards.get(promptId);
    this.#cards.delete(promptId);
    const messageId = card?.buttons.length ? await card.sent : null;
    if (card && messageId) await this.hooks.edit(messageId, closedCard(card.text, outcome));
  }

  /** Tells the owner how the run ended. The stored task goes only once Telegram has the message. */
  async #report(status: RunStatus, reason?: string): Promise<void> {
    const task = this.#task;
    const progress = this.#progress;
    const shot = this.#shot;
    this.#shot = false;
    // A run started at the computer is not reported.
    if (!task) return void progress?.finish(status);
    // A message still in the queue starts the next run, which has a result of its own.
    const more = this.#queued > 0 || this.#sending;
    if (!more) this.#task = null;
    const result = this.#deliver(resultText(status, reason, answerOf(this.#entries), shot));
    void progress?.finish(status);
    const delivered = await result;
    if (delivered !== null && !more) await this.#clearStored(task);
  }

  /** Nothing is owed to the owner any more. */
  async #finish(): Promise<void> {
    const task = this.#task;
    this.#task = null;
    if (task) await this.#clearStored(task);
  }

  #clearStored(task: RemoteTask): Promise<void> {
    return this.#update(s => (s.task?.id === task.id ? { ...s, task: null } : s));
  }

  /** Stops following the conversation. */
  #leave(): void {
    this.#connection.unsubscribe?.();
    this.#connection.unsubscribe = undefined;
    this.#connection.conversationId = null;
    this.#connection.tabId = null;
    this.#task = null;
    void this.#progress?.finish('stopped');
    this.#progress = null;
    this.#entries = [];
    this.#shot = false;
    this.#queued = 0;
    for (const id of [...this.#cards.keys()]) void this.#closeCard(id, 'withdrawn');
  }

  async #snapshot(conversationId: string): Promise<Snapshot | null> {
    const snapshot = (await this.manager.snapshot(conversationId)) as Snapshot;
    return snapshot.conversation ? snapshot : null;
  }

  #newProgress(messageId?: number | null): Progress {
    return new Progress(
      {
        say: text => this.#deliver(text),
        edit: (id, text) => this.hooks.edit(id, text),
        update: change => this.#update(change),
      },
      messageId,
    );
  }

  #update(change: (slice: ThreadState) => ThreadState): Promise<void> {
    return this.hooks.update(s => withThread(s, this.threadId, change));
  }

  #deliver(text: string | Formatted, buttons?: Keyboard): Promise<number | null> {
    return this.hooks.say(text, buttons, this.threadId);
  }

  #say(text: string): void {
    void this.#deliver(text);
  }
}

export class Bridge {
  readonly #lanes = new Map<number | undefined, Lane>();

  constructor(
    readonly manager: Manager,
    readonly hooks: BridgeHooks,
  ) {}

  /** Whether the owner still waits for a result in any thread. */
  get busy(): boolean {
    return [...this.#lanes.values()].some(lane => lane.busy);
  }

  async handle(update: TelegramUpdate, state: TelegramState): Promise<void> {
    const incoming = readUpdate(update, state);
    switch (incoming.kind) {
      case 'drop':
        return;
      case 'pair':
        await this.hooks.update(s => ({ ...s, owner: incoming.owner, pairing: null }));
        void this.hooks.say(t('telegram.paired'), undefined, incoming.threadId);
        return;
      case 'unsupported':
        void this.hooks.say(t('telegram.textOnly'), undefined, incoming.threadId);
        return;
      case 'command':
        return this.#lane(incoming.threadId).command(incoming.name, threadOf(state, incoming.threadId), incoming.args);
      case 'task':
        return this.#lane(incoming.threadId).run(incoming.text, incoming.messageId, threadOf(state, incoming.threadId));
      case 'model-press':
        return this.#lane(incoming.threadId).modelPress(incoming, threadOf(state, incoming.threadId));
      case 'press': {
        const owner = [...this.#lanes.values()].find(lane => lane.hasCard(incoming.promptId));
        const lane = owner ?? this.#lane(incoming.threadId);
        return lane.press(incoming, threadOf(state, lane.threadId));
      }
    }
  }

  /**
   * Worker start: every thread with a message that had no result yet is followed again. A run the worker was killed in
   * is marked as interrupted by the RunManager's restore, before or after this.
   */
  async recover(state: TelegramState): Promise<void> {
    const ids: Array<number | undefined> = [
      undefined,
      ...Object.keys(state.threads ?? {})
        .map(Number)
        .filter(Number.isInteger),
    ];
    for (const id of ids) {
      const slice = threadOf(state, id);
      if (slice.task || slice.progress) await this.#lane(id).recover(slice);
    }
  }

  /** The bot is disconnected: its tasks stop, and nothing more is sent. */
  async close(state: TelegramState): Promise<void> {
    const lanes = [...this.#lanes.values()];
    this.#lanes.clear();
    for (const lane of lanes) await lane.close(threadOf(state, lane.threadId));
  }

  #lane(threadId?: number): Lane {
    let lane = this.#lanes.get(threadId);
    if (!lane) {
      lane = new Lane(this.manager, this.hooks, threadId);
      this.#lanes.set(threadId, lane);
    }
    return lane;
  }
}
