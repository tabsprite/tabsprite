// A run on Google's `agy`. Its own agent loop decides what to do next; it reaches the browser only through the calls
// handled here, which go through the same checks as those of our loop: the run's tool list, the approvals and hand-overs
// below `LayerPort.call`, the guards, and the refusal of `done` for an action whose result was not seen. What it did is
// recorded in the conversation in the same form, so the panel, Telegram and a later run on another model read it alike.
import type { Result } from '@src/browser-control';
import { attachmentBytes, readAttachment } from '@src/agent/attachments';
import { applyCompaction, latestCompaction } from '@src/agent/compaction';
import { refusal, unverifiedLines } from '@src/agent/completion';
import { messageEntries } from '@src/agent/context';
import { assistantDisplay } from '@src/agent/display';
import { ERROR_STOP, NO_EFFECT_STOP } from '@src/agent/guards';
import { AgentLoop, CONTEXT_LIMIT } from '@src/agent/loop';
import type { CallOutcome, LoopEnd, LoopOptions } from '@src/agent/loop';
import { note, storedResult } from '@src/agent/records';
import { kindOf, PAGE_ACTIONS } from '@src/agent/tools';
import { wireEffort } from '@src/llm/profiles';
import type { ToolCallRequest } from '@src/llm';
import { activeBranch, newId } from '@src/store/conversations';
import { learnFacts } from '@src/store/settings';
import type { Entry, Usage } from '@src/store/types';
import { addUsage, ZERO_USAGE } from '@src/store/types';
import { t } from '@src/ui/i18n';
import type { ToolRow } from '@src/ui/protocol';
import type { AgentEvent, AgentInput } from '../../../../packages/bridge-protocol/index';
import { antigravityReason } from './antigravity';
import { NativeHostClient } from './client';
import type { AgentTaskPort } from './client';

type Prompt = Extract<AgentInput, { type: 'prompt' }>['parts'];
type Turn = Extract<AgentEvent, { type: 'turn' }>;
type Image = Extract<Prompt[number], { image: unknown }>['image'];

const STEERING = 'skipped: the user sent a message.';
const ONLY_DONE = 'skipped: only done is available now.';
const IMAGES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] satisfies Image['mimeType'][];

function image(data: string, mimeType: string): Image | undefined {
  return IMAGES.includes(mimeType) ? { data, mimeType: mimeType as Image['mimeType'] } : undefined;
}

/**
 * The conversation so far, as one prompt: `agy` starts each run knowing nothing of it. The user's messages are whole.
 * Earlier replies are there with the names of the calls they made, but not the results: those pages have moved on. Null
 * when what is always kept does not fit in `budget` characters.
 */
export function openingPrompt(branch: Entry[], unverified: ReadonlySet<string>, budget: number): Prompt | null {
  let entries = messageEntries(branch);
  const compaction = latestCompaction(branch);
  if (compaction) entries = applyCompaction(entries, compaction, unverified);
  entries = entries.filter(e => e.message.role !== 'tool' && e.appOwned?.kind !== 'header');
  const newest = entries.findLastIndex(e => e.message.role === 'user' && !e.appOwned);
  const blocks: Array<{ parts: Prompt; size: number; keep: boolean }> = entries.map((e, i) => {
    const lines: string[] = [];
    const images: Prompt = [];
    for (const p of e.message.parts) {
      if (p.type === 'text' && !(i < newest && p.attached?.kind === 'outline')) lines.push(p.text);
      if (p.type === 'tool-call') lines.push(`(called ${p.toolName} ${JSON.stringify(p.input)})`);
      const sent = p.type === 'image' && image(p.data, p.mediaType);
      if (sent) images.push({ text: (p as { note: string }).note }, { image: sent });
    }
    const body = lines.join('\n');
    const text = e.appOwned ? body : `<${e.message.role}-message>\n${body}\n</${e.message.role}-message>`;
    return { parts: [{ text }, ...images], size: text.length, keep: e.message.role === 'user' };
  });
  let size = blocks.reduce((n, b) => n + b.size, 0);
  const kept = blocks.filter(b => {
    if (size <= budget || b.keep) return true;
    size -= b.size;
    return false;
  });
  if (size > budget) return null;
  return [
    { text: 'The conversation, oldest message first. Work on the last user message.' },
    ...kept.flatMap(b => b.parts),
  ];
}

export class DelegatedRun extends AgentLoop {
  readonly #close = new AbortController();
  readonly #reply: { id: string };
  #port!: AgentTaskPort;
  #events: AgentEvent[] = [];
  #wake = Promise.withResolvers<void>();
  /** The words of the reply being written. */
  #text = '';
  /** The conversation's size in tokens, as `agy` last said. */
  #context?: number;
  #window: number;
  #steps = 0;
  #spent: Usage = ZERO_USAGE;
  #acted = false;
  #refusals = 0;
  #plainEndings = 0;
  /** Set when a guard or the turn limit stops the run: how it ends, unless a last `done` says more. */
  #stopping: LoopEnd | null = null;

  constructor(options: LoopOptions) {
    const reply = { id: '' };
    super({
      ...options,
      // Our loop's own events, such as a hand-over's, name the reply it is writing; here that is ours.
      emit: event => options.emit('messageId' in event ? { ...event, messageId: reply.id } : event),
    });
    this.#reply = reply;
    this.#window = options.model.profile.contextWindow;
  }

  override get turns(): number {
    return this.#steps;
  }

  override async run(): Promise<LoopEnd> {
    const { emit, signal, runId } = this.options;
    emit({ type: 'agent_start', runId });
    try {
      const end = await this.#work();
      if (end.summary) {
        const parts = [{ type: 'text' as const, text: end.summary }];
        emit({ type: 'message_end', entry: assistantDisplay(await this.writer.message({ role: 'assistant', parts })) });
      }
      return end;
    } catch (error) {
      if (signal.aborted) {
        await this.#finishReply();
        return this.#ending({ status: 'stopped' });
      }
      await this.#finishReply();
      return this.#failed(antigravityReason(error));
    } finally {
      this.#close.abort();
      emit({ type: 'agent_end', runId });
    }
  }

  #ending(end: Partial<LoopEnd> & { status: LoopEnd['status'] }): LoopEnd {
    return { usage: this.#spent, turns: this.#steps, ...end };
  }

  #failed(reason: string, cause: LoopEnd['cause'] = 'provider'): LoopEnd {
    return this.#ending({ status: 'failed', outcome: 'failed', reason, cause });
  }

  async #work(): Promise<LoopEnd> {
    const { model, system, tools, signal } = this.options;
    await this.firstTurn();
    const unverified = new Set(this.debt.map(d => d.toolCallId));
    // Half the window, at 4 characters a token: the rest is for the task.
    const budget = model.profile.contextWindow * 2;
    const branch = await activeBranch(this.options.conversationId);
    let prompt = openingPrompt(branch, unverified, budget - system.length);
    if (!prompt) return this.#failed(CONTEXT_LIMIT, 'context');
    signal.throwIfAborted();
    const task = {
      model: `${model.ref.model}-${wireEffort(model.profile, model.reasoning) ?? 'medium'}`,
      instructions: system,
      tools: tools.map(({ name, description, parameters }) => ({
        name,
        description,
        parameters: parameters as Record<string, unknown>,
      })),
    };
    this.#port = new NativeHostClient().agent(task, AbortSignal.any([signal, this.#close.signal]), event => {
      this.#events.push(event);
      this.#wake.resolve();
    });
    this.#port.ended.catch(() => undefined);
    for (;;) {
      const result = await this.#turn(prompt);
      if ('status' in result) return result;
      prompt = result;
    }
  }

  async #next(): Promise<AgentEvent> {
    while (!this.#events.length) {
      this.#wake = Promise.withResolvers();
      await Promise.race([this.#wake.promise, this.#port.ended]);
    }
    this.options.signal.throwIfAborted();
    return this.#events.shift()!;
  }

  /** One turn of `agy`: many steps of its model, up to where it stops by itself. Then the run's end, or what to say. */
  async #turn(prompt: Prompt): Promise<LoopEnd | Prompt> {
    this.#port.send({ type: 'prompt', parts: [...prompt, { text: await this.header() }] });
    let interrupted = false;
    for (;;) {
      const event = await this.#next();
      if (event.type === 'text') this.#say(event.text);
      else if (event.type === 'context') this.#measure(event);
      else if (event.type === 'call') {
        const call = { toolCallId: event.callId, toolName: event.name, input: event.input };
        const outcome = await this.#call(call, interrupted);
        if (outcome.done) return this.#done(outcome.done);
        const state = await this.header();
        this.#port.send({
          type: 'result',
          callId: call.toolCallId,
          text: `${outcome.text}\n${state}`,
          isError: outcome.isError,
          ...(outcome.image ? { image: image(outcome.image.data, outcome.image.mediaType) } : {}),
        });
        this.options.signal.throwIfAborted();
        if (!interrupted && (this.hasSteering() || (!this.#stopping && this.#mustStop()))) {
          interrupted = true;
          this.#port.send({ type: 'interrupt' });
        }
      } else if (event.type === 'turn') {
        if (event.usage) this.#spent = addUsage(this.#spent, { ...ZERO_USAGE, ...event.usage });
        return this.#after(event);
      }
    }
  }

  #measure({ used, window }: Extract<AgentEvent, { type: 'context' }>) {
    this.#context = used;
    if (window === this.#window) return;
    this.#window = window;
    const { providerId, model } = this.options.model.ref;
    void learnFacts(providerId, undefined, model, { contextWindow: window });
  }

  #say(text: string) {
    if (!this.#reply.id) this.#startReply();
    this.#text += text;
    this.options.emit({ type: 'message_update', id: this.#reply.id, text: this.#text });
  }

  #startReply() {
    this.#reply.id = newId();
    this.#steps++;
    this.options.emit({ type: 'turn_start', turn: this.#steps });
    this.options.emit({ type: 'message_start', id: this.#reply.id });
  }

  /** Stores what was said, with the call that followed it. */
  async #finishReply(call?: ToolCallRequest): Promise<void> {
    if (!this.#reply.id && !call) return;
    if (!this.#reply.id) this.#startReply();
    const { model, startedAt } = this.options;
    const text = this.#text.trim();
    this.#text = '';
    const entry = await this.writer.message(
      {
        role: 'assistant',
        parts: [
          ...(text ? [{ type: 'text' as const, text }] : []),
          ...(call ? [{ type: 'tool-call' as const, ...call, input: call.input ?? {} }] : []),
        ],
      },
      {
        id: this.#reply.id,
        meta: {
          model: model.ref,
          reasoning: model.reasoning,
          ...(this.#context ? { context: this.#context } : {}),
          ...(startedAt ? { runStartedAt: startedAt } : {}),
        },
      },
    );
    this.options.emit({ type: 'message_end', entry: assistantDisplay(entry) });
    this.options.emit({ type: 'turn_end', turn: this.#steps });
    if (!call) this.#reply.id = '';
  }

  async #call(call: ToolCallRequest, interrupted: boolean): Promise<CallOutcome> {
    await this.#finishReply(call);
    const kind = kindOf(call.toolName, call.input as Record<string, unknown>);
    // Nothing more is done in a turn that was cut short; `done` still counts, as the run is over then.
    const skip =
      call.toolName === 'done' ? '' : this.#stopping ? ONLY_DONE : interrupted || this.hasSteering() ? STEERING : '';
    const outcome: CallOutcome = skip
      ? { call, kind, text: skip, isError: true, skipped: true }
      : await this.#execute(call, kind);
    const { result, text, isError } = outcome;
    const stored = result && storedResult(result);
    await this.writer.toolResult(call.toolCallId, call.toolName, text, isError, stored, outcome.image);
    this.options.emit({
      type: 'tool_execution_end',
      messageId: this.#reply.id,
      row: {
        ...this.#row(call, outcome.skipped ? 'skipped' : isError ? 'failed' : 'done'),
        text,
        result: stored,
        ...(result?.receipt?.allowedBy ? { allowedBy: result.receipt.allowedBy } : {}),
        ...(outcome.image?.thumb ? { thumbnail: outcome.image.thumb } : {}),
      },
    });
    this.#reply.id = '';
    await this.writer.run({ turns: this.#steps, debt: this.debt, guards: this.guards.state });
    return outcome;
  }

  #row(call: ToolCallRequest, status: ToolRow['status']): ToolRow {
    return { toolCallId: call.toolCallId, tool: call.toolName, args: call.input, status };
  }

  async #execute(call: ToolCallRequest, kind: CallOutcome['kind']): Promise<CallOutcome> {
    const { layer, conversationId, signal } = this.options;
    const args = call.input as Record<string, unknown>;
    this.options.emit({ type: 'tool_execution_start', messageId: this.#reply.id, row: this.#row(call, 'running') });
    const refused = await this.beforeToolCall(call);
    if (refused) return this.afterToolCall(refused);
    // On disk before anything is dispatched, as for every run.
    await this.writer.intent(call.toolCallId, call.toolName, args);
    if (call.toolName === 'done') return this.#judge(call, kind, args);
    const own = (r: { text: string; isError: boolean }) => this.afterToolCall({ call, kind, ...r });
    if (call.toolName === 'read_attachment')
      return own(await readAttachment(args, { conversationId, wrap: (text, source) => layer.wrap(text, source) }));
    if (this.options.tools.find(tool => tool.name === call.toolName)?.source === 'agent')
      return own(
        (await this.options.agentTool?.(call, signal)) ?? {
          text: `error: ${call.toolName} is not available.`,
          isError: true,
        },
      );
    let sent = kind === 'mutate' && call.toolName !== 'tabs' ? { ...args, observe: 'diff' } : args;
    if (call.toolName === 'upload') {
      const { attachmentIds, ...rest } = sent as Record<string, unknown>;
      const files = await attachmentBytes(attachmentIds, conversationId);
      if ('error' in files) return own({ text: `error NOT_FOUND (nothing dispatched)\n${files.error}`, isError: true });
      sent = { ...rest, attachments: files.files };
    }
    const result = await layer.call(call.toolName, sent, signal);
    if (PAGE_ACTIONS.has(call.toolName) && reached(result)) this.#acted = true;
    return this.afterToolCall({ call, kind, text: result.text, isError: !result.ok, result });
  }

  /** Accepts or refuses `done`, as our loop does: success is refused while an action's result was not seen. */
  async #judge(call: ToolCallRequest, kind: CallOutcome['kind'], args: Record<string, unknown>): Promise<CallOutcome> {
    const tabs = this.debt.length ? await this.options.layer.tabs().catch(() => null) : null;
    const open = new Set(tabs?.tabs.map(tab => tab.tabId));
    for (const d of this.debt) if (tabs && d.state === 'open' && !open.has(d.tabId)) d.state = 'unverifiable';
    const unseen = this.debt.filter(d => d.state === 'open');
    let outcome = (['success', 'partial', 'failed'] as const).find(o => o === args.outcome) ?? 'partial';
    let text = 'done: the run ends.';
    if (outcome === 'success' && unseen.length) {
      text = refusal(unseen);
      if (++this.#refusals < 2 && !this.#stopping) return { call, kind, text, isError: true };
      outcome = 'partial';
    }
    const lost = unverifiedLines(this.debt).map(line => `- ${line}`);
    const summary = [String(args.summary ?? ''), ...(lost.length ? [lost.join('\n')] : [])]
      .filter(Boolean)
      .join('\n\n');
    return { call, kind, text, isError: false, done: { outcome, summary } };
  }

  #done({ outcome, summary }: NonNullable<CallOutcome['done']>): LoopEnd {
    // Stopped at the turn limit, the run stays open to Continue.
    if (this.#stopping?.status === 'capped') return this.#ending({ ...this.#stopping, summary });
    const told = this.#stopping && outcome === 'success' ? 'partial' : outcome;
    const why = this.#stopping ? { reason: this.#stopping.reason, cause: this.#stopping.cause } : {};
    return this.#ending({ status: told === 'failed' ? 'failed' : 'done', outcome: told, summary, ...why });
  }

  /** Whether a guard or the turn limit stops the run now. */
  #mustStop(): boolean {
    const { errorsInRow, noEffect } = this.guards.state;
    if (errorsInRow >= ERROR_STOP)
      this.#stopping = this.#failed(`${ERROR_STOP} calls in a row failed.`, 'guard_errors');
    else if (Object.values(noEffect).some(n => n >= NO_EFFECT_STOP))
      this.#stopping = this.#failed(`an action had no effect ${NO_EFFECT_STOP} times.`, 'guard_no_effect');
    else if (this.#steps >= this.options.turnCap)
      this.#stopping = this.#ending({
        status: 'capped',
        outcome: 'partial',
        reason: 'the run reached its turn limit.',
      });
    return !!this.#stopping;
  }

  /** After a turn: how the run ends, or the next prompt. */
  async #after({ end }: Turn): Promise<LoopEnd | Prompt> {
    const said = !!this.#text.trim();
    await this.#finishReply();
    if (end === 'limit') return this.#failed(t('antigravity.run.limit'));
    if (end === 'failed' || end === 'refused' || end === 'cut')
      return this.#failed(t('antigravity.run.failed', { code: end }), end === 'cut' ? 'cut' : 'provider');
    if (this.hasSteering()) {
      const parts: Prompt = [];
      for (const text of this.options.takeSteering?.() ?? []) {
        const entry = await this.writer.userMessage(text);
        this.options.emit({ type: 'message_end', entry: { kind: 'user', id: entry.id, text, at: entry.at } });
        parts.push({ text: `<user-message>\n${text}\n</user-message>` });
      }
      return parts;
    }
    if (this.#stopping && end === 'interrupted')
      return this.#tell(
        `the run is stopping: ${this.#stopping.reason} Only done is available now: call done with "partial" or "failed" and an honest summary of what was and was not done.`,
      );
    if (this.#stopping) return this.#ending(this.#stopping);
    if (!said) return this.#failed(t('antigravity.run.failed', { code: 'incomplete_stream' }));
    if (!this.#acted) return this.#ending({ status: 'done', outcome: 'success' });
    // Plain words after an action: asked once for `done`, then taken as partial.
    if (++this.#plainEndings >= 2) return this.#ending({ status: 'done', outcome: 'partial' });
    return this.#tell('you acted on a page in this run; finish with `done` and an honest outcome.');
  }

  async #tell(text: string): Promise<Prompt> {
    await this.writer.appNote(text);
    return [{ text: note(text) }];
  }
}

const reached = (r: Result) => (r.ok ? r.receipt?.dispatched !== false : r.error?.delivered !== false);
