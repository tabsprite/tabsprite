// The message that says what a run is doing. It is sent once and then edited, so the phone does not buzz at every step.
import type { RunStatus } from '@src/store/types';
import type { ToolRow } from '@src/ui/protocol';
import { progressText, stepLine } from './render';
import type { ThreadState } from './store';

/** Telegram allows about one message a second in a chat, edits included, and the results need room too. */
export const EDIT_EVERY_MS = 3_000;

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export interface ProgressHooks<S extends Pick<ThreadState, 'progress'> = ThreadState> {
  say(text: string): Promise<number | null>;
  edit(messageId: number, text: string): Promise<void>;
  update(change: (state: S) => S): Promise<void>;
}

export class Progress<S extends Pick<ThreadState, 'progress'> = ThreadState> {
  #status: RunStatus = 'running';
  #steps: string[] = [];
  #startedAt = Date.now();
  #endedAt: number | null = null;
  #sent = '';
  #refreshing = false;
  /** The message's ID, null when it did not arrive. Null until the message is sent. */
  #message: Promise<number | null> | null;

  /** `messageId`: the message from before a worker restart. Without one, nothing is sent until `show`. */
  constructor(
    readonly hooks: ProgressHooks<S>,
    messageId?: number | null,
  ) {
    this.#message = messageId ? Promise.resolve(messageId) : null;
  }

  get ended(): boolean {
    return this.#endedAt !== null;
  }

  /** What is known so far, with the time it took. */
  text(): string {
    return progressText(this.#status, this.#steps, (this.#endedAt ?? Date.now()) - this.#startedAt);
  }

  /** Sends the message, with a text of its own to begin with. Its ID is stored, so a restart can still change it. */
  show(text = this.#live()): void {
    this.#sent = text;
    this.#message = this.hooks.say(text).then(async id => {
      if (id !== null) await this.hooks.update(s => ({ ...s, progress: id }));
      return id;
    });
    if (this.#steps.length) void this.#refresh();
  }

  /** Takes over what the run did before a worker restart. */
  load(rows: ToolRow[], status: RunStatus, startedAt?: string): void {
    this.#steps = rows.flatMap(row => stepLine(row) ?? []);
    this.#status = status;
    if (startedAt) this.#startedAt = Date.parse(startedAt);
  }

  step(row: ToolRow): void {
    const line = stepLine(row);
    if (!line) return;
    this.#steps.push(line);
    void this.#refresh();
  }

  status(status: RunStatus): void {
    if (this.ended) return;
    this.#status = status;
    void this.#refresh();
  }

  /** The run is over: the message says how, and is not changed again. */
  async finish(status: RunStatus): Promise<void> {
    if (this.ended) return;
    this.#status = status;
    this.#endedAt = Date.now();
    const id = await this.#message;
    if (!id) return;
    await this.hooks.edit(id, this.text());
    await this.hooks.update(s => (s.progress === id ? { ...s, progress: null } : s));
  }

  /** The message while the run goes on: without the time, which would stand still between two steps. */
  #live(): string {
    return progressText(this.#status, this.#steps);
  }

  /** Brings the message up to date. Steps that come close together share an edit. */
  async #refresh(): Promise<void> {
    if (!this.#message || this.#refreshing) return;
    this.#refreshing = true;
    const id = await this.#message;
    while (id && !this.ended && this.#live() !== this.#sent) {
      await wait(EDIT_EVERY_MS);
      if (this.ended) break;
      this.#sent = this.#live();
      await this.hooks.edit(id, this.#sent);
    }
    this.#refreshing = false;
  }
}
