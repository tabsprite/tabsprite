import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { BridgeError, email, id, issuedClient } from '../bridge-protocol/index.ts';

const secret = z.string().min(1);
const session = z.strictObject({
  access: secret,
  refresh: secret,
  expires: z.number(),
  canInfer: z.boolean(),
});
const registration = z.strictObject({
  accountRef: id,
  client: issuedClient,
  subject: secret,
  // Kept while signed in, to name the account in Settings.
  email: email.optional(),
  session: session.optional(),
});
const stateSchema = z.strictObject({
  host: z.uuidv4(),
  accounts: z.array(registration),
  // Helper 0.1.0 let only one account work at a time. Now each Chrome profile uses the one it signed in to.
  active: id.optional(),
  // Issued by OpenAI to a sign-in that did not finish. The next one uses it once, rather than registering again.
  pending: issuedClient.optional(),
});
export type State = z.infer<typeof stateSchema>;
export type Registration = z.infer<typeof registration>;
export type Session = z.infer<typeof session>;

// SQLite's write reservation works across helper processes and dies with the
// process. No PID checks, stale lock deletion or long-lived helper. Store no secrets
// in the lock file.
export class Vault {
  readonly directory: string;
  constructor(directory: string) {
    this.directory = directory;
  }
  async locked<T>(signal: AbortSignal, action: (state: State, save: () => Promise<void>) => Promise<T>): Promise<T> {
    const dir = this.directory;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const info = await lstat(dir);
    if (!info.isDirectory() || info.mode & 0o077 || info.uid !== process.getuid?.())
      throw new BridgeError('unavailable');
    const lock = new DatabaseSync(join(dir, 'lock.sqlite'));
    try {
      for (;;) {
        signal.throwIfAborted();
        try {
          lock.exec('BEGIN IMMEDIATE');
          break;
        } catch (error) {
          if ((error as { errcode?: number }).errcode !== 5) throw error;
          await delay(40, undefined, { signal });
        }
      }
      const file = join(dir, 'accounts.json');
      let state: State;
      const save = async () => {
        const tmp = join(dir, randomUUID() + '.tmp');
        await writeFile(tmp, JSON.stringify(stateSchema.parse(state)), { mode: 0o600, flag: 'wx', flush: true });
        await rename(tmp, file);
      };
      try {
        const stat = await lstat(file);
        if (!stat.isFile() || stat.mode & 0o077 || stat.uid !== info.uid) throw new BridgeError('unavailable');
        state = stateSchema.parse(JSON.parse(await readFile(file, 'utf8')));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        state = { host: randomUUID(), accounts: [] };
        await save();
      }
      signal.throwIfAborted();
      return await action(state, save);
    } finally {
      lock.close();
    }
  }
}
