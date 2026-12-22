// A port owns one operation. Disconnecting it cancels only that operation, even
// when two Chrome windows are using the same credential store.
import {
  HOST,
  PROTOCOL,
  MAX_REPLY,
  MAX_REQUEST,
  BridgeError,
  hostFrame,
  results,
  operation,
  checkAuthorization,
  Events,
} from '../../../../packages/bridge-protocol/index';
import type { Capability, Operation, Result, Turn } from '../../../../packages/bridge-protocol/index';

type Params<K extends Capability> = Extract<Operation, { method: K }>['params'];
/** How long a reply may stay silent: a model can reason for minutes before it says anything. */
const SILENCE = 300_000;
/** Operations that wait for the user or a download, a little longer than the host's own limits. */
const UNARY: Partial<Record<Capability, number>> = {
  'auth.signIn': 185_000,
  'antigravity.signIn': 185_000,
  'antigravity.install': 605_000,
};
// Without a known account the host may still return to a registration an unfinished sign-in left.
const authorization = (url: string, returning: boolean) =>
  checkAuthorization(url, true) || (!returning && checkAuthorization(url, false));
const bytes = (value: string) => new TextEncoder().encode(value).length;

export class NativeHostClient {
  // Diagnostic only. Gate operations on the negotiated protocol and capabilities.
  hostVersion?: string;

  async call<K extends keyof Result>(method: K, params: Params<K>, signal: AbortSignal): Promise<Result[K]> {
    const value = await this.#exchange(method, params, signal);
    const result = results[method].safeParse(JSON.parse(value));
    if (!result.success) throw new BridgeError('invalid_request');
    return result.data as Result[K];
  }

  async stream(accountRef: string, body: Turn, signal: AbortSignal, emit: (text: string) => void) {
    await this.#exchange('responses.stream', { accountRef, body }, signal, emit);
  }

  #exchange<K extends Capability>(method: K, params: Params<K>, signal: AbortSignal, emit?: (text: string) => void) {
    return new Promise<string>((resolve, reject) => {
      if (signal.aborted) return reject(new BridgeError('cancelled'));
      const requestId = crypto.randomUUID();
      const message = operation.safeParse({ type: 'request', requestId, method, params });
      if (!message.success) return reject(new BridgeError('invalid_request'));
      if (bytes(JSON.stringify(message.data)) > MAX_REQUEST) return reject(new BridgeError('too_large'));
      const port = chrome.runtime.connectNative(HOST);
      const events = new Events();
      let ready = false;
      let settled = false;
      let authorized = false;
      let seq = 0;
      let total = 0;
      const chunks: string[] = [];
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
          const f = hostFrame.parse(value);
          if (f.requestId !== (ready ? requestId : 'hello')) throw new BridgeError('invalid_request');
          if (f.type === 'error') {
            close(new BridgeError(f.code === 'billing_stop' ? f.cause : f.code));
            return;
          }
          if (!ready) {
            if (f.type !== 'hello-ack' || f.capabilities.length !== 1 || f.capabilities[0] !== method)
              throw new BridgeError('unsupported_capability');
            this.hostVersion = /^\d+\.\d+\.\d+$/.test(f.hostVersion) ? f.hostVersion : undefined;
            ready = true;
            arm(emit ? SILENCE : (UNARY[method] ?? 60_000));
            port.postMessage(message.data);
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
            if (method !== 'auth.signIn' || seq !== 1 || !authorization(f.data, !!params.accountRef))
              throw new BridgeError('invalid_request');
            authorized = true;
            void chrome.tabs.create({ url: f.data }).catch(() => close(new BridgeError('unavailable')));
          } else if (emit && f.channel === 'sse') {
            arm(SILENCE);
            for (const block of events.push(f.data)) emit(block);
          } else if (!emit && f.channel === 'result') {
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
