// The Cloudflare Worker around handler.ts, and the storage of one pairing.
import { DurableObject } from 'cloudflare:workers';
import { handle } from './handler.ts';
import type { Claim, PairingStore } from './handler.ts';

interface Env {
  MANAGER_TOKEN: string;
  WEBHOOK_SECRET: string;
  /** Only for tests. */
  TELEGRAM_API?: string;
  PAIRINGS: DurableObjectNamespace<Pairing>;
}

const KEPT_MS = 10 * 60_000;

/**
 * One object for each QR code. A Durable Object and not KV: KV can answer "not there" for a minute after the bot was
 * created, and could give a claim out twice. That the code was used stays stored; the token goes.
 */
export class Pairing extends DurableObject<Env> implements PairingStore {
  async used(): Promise<boolean> {
    return (await this.ctx.storage.get('used')) === true;
  }

  async put(claim: Claim): Promise<void> {
    if (await this.used()) return;
    await this.ctx.storage.put({ used: true, claim, expiresAt: Date.now() + KEPT_MS });
    await this.ctx.storage.setAlarm(Date.now() + KEPT_MS);
  }

  async take(): Promise<Claim | null> {
    const { storage } = this.ctx;
    const claim = await storage.get<Claim>('claim');
    if (!claim) return null;
    const expiresAt = (await storage.get<number>('expiresAt')) ?? 0;
    await this.alarm();
    await storage.deleteAlarm();
    return expiresAt > Date.now() ? claim : null;
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.delete(['claim', 'expiresAt']);
  }
}

export default {
  fetch: (request: Request, env: Env): Promise<Response> =>
    handle(request, {
      managerToken: env.MANAGER_TOKEN,
      webhookSecret: env.WEBHOOK_SECRET,
      api: env.TELEGRAM_API,
      pairing: nonce => env.PAIRINGS.get(env.PAIRINGS.idFromName(nonce)),
    }),
};
