// Which sign-in of `agy` belongs to this Chrome profile: a random name for a folder that the helper keeps for it.
import { z } from 'zod';

const KEY = 'tabsprite.antigravity.profile';
let last: Promise<unknown> = Promise.resolve();

async function read(): Promise<string> {
  const saved = z.uuid().safeParse((await chrome.storage.local.get(KEY))[KEY]);
  if (saved.success) return saved.data;
  const made = crypto.randomUUID();
  await chrome.storage.local.set({ [KEY]: made });
  return made;
}

/** One after the other, so that two first requests do not make two names. */
export function antigravityProfile(): Promise<string> {
  const next = last.then(read, read);
  last = next;
  return next;
}
