import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { BridgeError, DIRECT, RESOURCE } from '../bridge-protocol/index.ts';
import type { Send } from './port.ts';
import type { Registration, Session, State, Vault } from './storage.ts';
import { log, word } from './log.ts';
import { authorize, REVOKE, TOKEN, validateIdentity } from './oauth.ts';

const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
  token_type: z.string().regex(/^bearer$/i),
  scope: z.string().optional(),
  id_token: z.string().optional(),
});
const terminal = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);
function session(t: z.infer<typeof tokens>, previous?: Session): Session {
  return {
    access: t.access_token,
    refresh: t.refresh_token,
    expires: Date.now() + t.expires_in * 1000,
    canInfer: t.scope === undefined ? (previous?.canInfer ?? false) : t.scope.split(/\s+/).includes(DIRECT),
  };
}
function summary(state: State, account: Registration) {
  return {
    accountRef: account.accountRef,
    accountLabel: 'ChatGPT ' + (state.accounts.indexOf(account) + 1),
    canInfer: !!account.session?.canInfer,
  };
}

export class Accounts {
  readonly vault: Vault;
  readonly request: typeof fetch;
  constructor(vault: Vault, request: typeof fetch = fetch) {
    this.vault = vault;
    this.request = request;
  }

  status(ref: string | undefined, signal: AbortSignal) {
    return this.vault.locked(signal, async state => {
      const account = state.accounts.find(a => a.accountRef === (ref ?? state.active));
      if (!account?.session || account.accountRef !== state.active) return { signedIn: false };
      return { signedIn: true, ...summary(state, account) };
    });
  }

  async signIn(ref: string | undefined, signal: AbortSignal, send: Send) {
    const { host, client, subject, active } = await this.vault.locked(signal, async (state, save) => {
      const account = state.accounts.find(a => a.accountRef === ref);
      if (ref && !account) throw new BridgeError('account_mismatch');
      const pending = ref ? undefined : state.pending;
      // Used once: were OpenAI to refuse it, the try after this one registers anew.
      if (pending) {
        delete state.pending;
        await save();
      }
      return {
        host: state.host,
        client: account?.client ?? pending,
        subject: account?.subject,
        active: state.active,
      };
    });
    const auth = await authorize(host, client, signal, send);
    // OpenAI lists the app from here on, whatever happens to the rest of this sign-in.
    if (!ref)
      await this.vault.locked(signal, async (state, save) => {
        if (state.accounts.some(a => a.client === auth.client)) return;
        state.pending = auth.client;
        await save();
      });
    const response = await this.request(TOKEN, {
      method: 'POST',
      signal,
      redirect: 'error',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: auth.client,
        code: auth.code,
        code_verifier: auth.verifier,
        redirect_uri: auth.redirect,
        resource: RESOURCE,
      }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      log('token_refused', { status: response.status, error: word(data?.error?.code ?? data?.error) });
      throw new BridgeError('auth_denied');
    }
    const issued = tokens.parse(await response.json());
    log('token_received', { idToken: !!issued.id_token });
    if (!issued.id_token) throw new BridgeError('auth_denied');
    const sub = await validateIdentity(this.request, issued.id_token, auth.client, auth.nonce, signal);
    log('identity_verified');
    if (subject && sub !== subject) throw new BridgeError('account_mismatch');
    return this.vault.locked(signal, async (state, save) => {
      if (state.host !== host || state.active !== active) throw new BridgeError('account_mismatch');
      let account = state.accounts.find(a => a.client === auth.client);
      if (account && (account.subject !== sub || (ref && ref !== account.accountRef)))
        throw new BridgeError('account_mismatch');
      if (!account) {
        if (ref) throw new BridgeError('account_mismatch');
        account = { client: auth.client, subject: sub, accountRef: randomUUID() };
        state.accounts.push(account);
      }
      if (state.pending === auth.client) delete state.pending;
      account.session = session(issued);
      state.active = account.accountRef;
      await save();
      log('signed_in', { canInfer: account.session.canInfer });
      return summary(state, account);
    });
  }

  signOut(ref: string, signal: AbortSignal) {
    return this.vault.locked(signal, async (state, save) => {
      const account = state.accounts.find(a => a.accountRef === ref);
      if (!account) throw new BridgeError('account_mismatch');
      let revocationConfirmed = false;
      if (account.session) {
        const body = new URLSearchParams({
          token: account.session.refresh,
          token_type_hint: 'refresh_token',
          client_id: account.client,
        });
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
        for (let attempt = 0; attempt < 3 && !deadline.aborted; attempt++) {
          try {
            if (attempt) await delay(250 * attempt, undefined, { signal: deadline });
            const response = await this.request(REVOKE, { method: 'POST', redirect: 'error', body, signal: deadline });
            revocationConfirmed = response.status === 200;
            if (response.status < 500) break;
          } catch {
            // Finish local sign-out even if the revocation endpoint stays unreachable.
          }
        }
        delete account.session;
        if (state.active === ref) delete state.active;
        await save();
      }
      return { revocationConfirmed };
    });
  }

  access(ref: string, signal: AbortSignal): Promise<string> {
    return this.vault.locked(signal, async (state, save) => {
      if (state.active !== ref) throw new BridgeError('account_mismatch');
      const account = state.accounts.find(a => a.accountRef === ref);
      const old = account?.session;
      if (!account || !old) throw new BridgeError('auth_required');
      if (!old.canInfer) throw new BridgeError('grant_missing');
      if (old.expires > Date.now() + 60_000) return old.access;
      // Finish the rotation even if the caller disconnects. A lost response keeps the
      // session: should the token be spent, the next try answers refresh_token_reused.
      const response = await this.request(TOKEN, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: account.client,
          refresh_token: old.refresh,
          resource: RESOURCE,
        }),
      }).catch(() => {
        throw new BridgeError('unavailable');
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        const code = typeof data?.error === 'string' ? data.error : data?.error?.code;
        log('refresh_refused', { status: response.status, error: word(code) });
        if (terminal.has(code)) {
          delete account.session;
          delete state.active;
          await save();
          throw new BridgeError('auth_required');
        }
        throw new BridgeError('unavailable');
      }
      const rotated = tokens.parse(await response.json());
      account.session = session(rotated, old);
      await save();
      log('refreshed', { canInfer: account.session.canInfer });
      if (!account.session.canInfer) throw new BridgeError('grant_missing');
      return account.session.access;
    });
  }
}
