// A port owns one operation. Disconnecting it cancels only that operation, even
// when two Chrome windows are using the same credential store.
import {
  HELPER_ID,
  PROTOCOL,
  MAX_REPLY,
  MAX_REQUEST,
  BridgeError,
  helperFrame,
  results,
  operation,
  checkAuthorization,
  checkGoogleAuthorization,
  checkGoogleVerification,
  Events,
  agentEvent,
} from '../../../../packages/bridge-protocol/index';
import type {
  AgentEvent,
  AgentInput,
  AgentTask,
  Capability,
  Operation,
  Result,
  Turn,
} from '../../../../packages/bridge-protocol/index';
import { antigravityProfile } from './antigravity-profile';

type Params<K extends Capability> = Extract<Operation, { method: K }>['params'];
/** How long a reply may stay silent: a model can reason for minutes before it says anything. */
const SILENCE = 300_000;
/** Operations that wait for the user or a download, a little longer than the helper's own limits. */
const UNARY: Partial<Record<Capability, number>> = {
  'auth.signIn': 185_000,
  'antigravity.signIn': 185_000,
  'antigravity.install': 605_000,
};
// Without a known account the helper may still return to a registration an unfinished sign-in left.
const authorization = (url: string, returning: boolean) =>
  checkAuthorization(url, true) || (!returning && checkAuthorization(url, false));
/** Helper 0.1.0 has one Google sign-in for the Mac user, and refuses a request that names a profile. */
const knowsProfiles = (version: string | undefined) => !!version && version !== '0.1.0';
const bytes = (value: string) => new TextEncoder().encode(value).length;

export interface AgentTaskPort {
  send: (input: AgentInput) => void;
  ended: Promise<never>;
}
/** Both directions of a task: what the helper reports, and what it is sent once it has taken the request. */
interface Conversation {
  emit: (event: AgentEvent) => void;
  waiting: AgentInput[];
  send?: (input: AgentInput) => void;
}

export class HelperClient {
  // Diagnostic only. Gate operations on the negotiated protocol and capabilities.
  helperVersion?: string;

  async call<K extends keyof Result>(method: K, params: Params<K>, signal: AbortSignal): Promise<Result[K]> {
    const value = await this.#exchange(method, await this.#own(method, params), signal);
    const result = results[method].safeParse(JSON.parse(value));
    if (!result.success) throw new BridgeError('invalid_request');
    return result.data as Result[K];
  }

  async stream(accountRef: string, body: Turn, signal: AbortSignal, emit: (text: string) => void) {
    await this.#exchange('responses.stream', { accountRef, body }, signal, emit);
  }

  /** Starts a task on `agy`. `ended` rejects when it is over, `cancelled` once `signal` ends it, and never resolves. */
  agent(task: AgentTask, signal: AbortSignal, emit: (event: AgentEvent) => void): AgentTaskPort {
    const talk: Conversation = { emit, waiting: [] };
    const ended = this.#own('antigravity.run', task)
      .then(own => this.#exchange('antigravity.run', own, signal, undefined, talk))
      .then(() => {
        throw new BridgeError('internal_error');
      });
    return { ended, send: input => (talk.send ? talk.send(input) : void talk.waiting.push(input)) };
  }

  /** Names this Chrome profile, so that `agy` uses the Google account signed in to here. */
  async #own<K extends Capability>(method: K, params: Params<K>): Promise<Params<K>> {
    if (!method.startsWith('antigravity.')) return params;
    return { ...params, profile: await antigravityProfile() } as Params<K>;
  }

  #exchange<K extends Capability>(
    method: K,
    params: Params<K>,
    signal: AbortSignal,
    emit?: (text: string) => void,
    conversation?: Conversation,
  ) {
    return new Promise<string>((resolve, reject) => {
      if (signal.aborted) return reject(new BridgeError('cancelled'));
      const requestId = crypto.randomUUID();
      const message = operation.safeParse({ type: 'request', requestId, method, params });
      if (!message.success) return reject(new BridgeError('invalid_request'));
      if (bytes(JSON.stringify(message.data)) > MAX_REQUEST) return reject(new BridgeError('too_large'));
      const port = chrome.runtime.connectNative(HELPER_ID);
      const events = new Events();
      let ready = false;
      let settled = false;
      let authorized = false;
      let page: Promise<chrome.tabs.Tab | undefined> | undefined;
      let seq = 0;
      let total = 0;
      const chunks: string[] = [];
      let line = '';
      const calls = new Set<string>();
      let timeout: ReturnType<typeof setTimeout>;
      const arm = (ms: number) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => close(new BridgeError('timeout')), ms);
      };
      const cancel = () => close(new BridgeError('cancelled'));
      function close(error?: BridgeError) {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', cancel);
        clearTimeout(timeout);
        if (error && ready) {
          try {
            port.postMessage({ type: 'cancel', requestId });
          } catch {
            // The port is already gone.
          }
        }
        port.disconnect();
        if (error) reject(error);
        else resolve(chunks.join(''));
      }
      signal.addEventListener('abort', cancel, { once: true });
      port.onDisconnect.addListener(() => {
        // Reading lastError consumes Chrome's diagnostic without logging its contents.
        void chrome.runtime.lastError;
        close(new BridgeError('unavailable'));
      });
      port.onMessage.addListener((value: unknown) => {
        if (settled) return;
        try {
          if (bytes(JSON.stringify(value)) > MAX_REPLY) throw new BridgeError('too_large');
          const f = helperFrame.parse(value);
          if (f.requestId !== (ready ? requestId : 'hello')) throw new BridgeError('invalid_request');
          if (f.type === 'error') {
            close(new BridgeError(f.code === 'billing_stop' ? f.cause : f.code));
            return;
          }
          if (!ready) {
            if (f.type !== 'hello-ack' || f.capabilities.length !== 1 || f.capabilities[0] !== method)
              throw new BridgeError('unsupported_capability');
            this.helperVersion = /^\d+\.\d+\.\d+$/.test(f.helperVersion) ? f.helperVersion : undefined;
            ready = true;
            arm(emit || conversation ? SILENCE : (UNARY[method] ?? 60_000));
            const request = message.data;
            if ('profile' in request.params && !knowsProfiles(this.helperVersion)) delete request.params.profile;
            port.postMessage(request);
            if (conversation) {
              conversation.send = input => {
                if (settled) return;
                const frame = { type: 'agent-input', requestId, input };
                if (bytes(JSON.stringify(frame)) > MAX_REQUEST) return close(new BridgeError('too_large'));
                port.postMessage(frame);
                if (input.type === 'result') calls.delete(input.callId);
                // The clock runs only while `agy` works, not while a tool does or the user is asked.
                if (!calls.size) arm(SILENCE);
              };
              conversation.waiting.splice(0).forEach(conversation.send);
            }
            return;
          }
          if (f.type === 'stream-end') {
            if (f.count !== seq || (method === 'auth.signIn' && !authorized)) throw new BridgeError('invalid_request');
            if (emit) events.finish();
            close();
            return;
          }
          if (f.type !== 'stream-chunk' || f.seq !== seq++) throw new BridgeError('invalid_request');
          if (f.channel === 'authorize') {
            // Google may want the account verified after the sign-in: a second page, and only then.
            const second = method === 'antigravity.signIn' && authorized && seq === 2;
            const expected =
              method === 'antigravity.signIn'
                ? (second ? checkGoogleVerification : checkGoogleAuthorization)(f.data)
                : method === 'auth.signIn' && authorization(f.data, 'accountRef' in params && !!params.accountRef);
            if ((seq !== 1 && !second) || !expected) throw new BridgeError('invalid_request');
            authorized = true;
            const url = f.data;
            const open = () => chrome.tabs.create({ url });
            // In place of the page that says the sign-in is complete, unless the user has closed it.
            page = page ? page.then(tab => chrome.tabs.update(tab!.id!, { url, active: true })).catch(open) : open();
            page.catch(() => close(new BridgeError('unavailable')));
          } else if (emit && f.channel === 'sse') {
            arm(SILENCE);
            for (const block of events.push(f.data)) emit(block);
          } else if (conversation && f.channel === 'agent') {
            line += f.data;
            if (line.length > MAX_REQUEST) throw new BridgeError('too_large');
            const lines = line.split('\n');
            line = lines.pop()!;
            for (const one of lines) {
              const event = agentEvent.parse(JSON.parse(one));
              if (event.type === 'call') calls.add(event.callId);
              if (event.type === 'turn') calls.clear();
              if (calls.size || event.type === 'turn') clearTimeout(timeout);
              else arm(SILENCE);
              conversation.emit(event);
            }
          } else if (!emit && !conversation && f.channel === 'result') {
            total += bytes(f.data);
            if (total > MAX_REQUEST) throw new BridgeError('too_large');
            chunks.push(f.data);
          } else throw new BridgeError('invalid_request');
        } catch (error) {
          close(error instanceof BridgeError ? error : new BridgeError('invalid_request'));
        }
      });
      arm(10_000);
      try {
        port.postMessage({
          type: 'hello',
          requestId: 'hello',
          protocol: PROTOCOL,
          extensionVersion: chrome.runtime.getManifest().version,
          capabilities: [method],
        });
      } catch {
        close(new BridgeError('unavailable'));
      }
    });
  }
}
