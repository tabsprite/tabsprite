// The one offscreen document Chrome allows an extension, shared by its users: saved files (blob URLs) and Telegram's
// long polling. It is closed only when nobody uses it. The worker forgets its own claims when it restarts, so the
// document is asked too.
const OFFSCREEN = 'offscreen.html';

export type OffscreenUser = 'blobs' | 'telegram';

const claims = new Set<OffscreenUser>();
let turn: Promise<unknown> = Promise.resolve();

/** Opening and closing one at a time: Chrome refuses a second document, and a close must not cut a new user off. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = turn.then(work);
  turn = result.catch(() => undefined);
  return result;
}

export async function hasOffscreen(): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN)],
  });
  return contexts.length > 0;
}

/** Opens the document unless it is open, and keeps it open for `user`. */
export function acquireOffscreen(user: OffscreenUser): Promise<void> {
  claims.add(user);
  return inTurn(async () => {
    if (await hasOffscreen()) return;
    await chrome.offscreen.createDocument({
      url: OFFSCREEN,
      reasons: [chrome.offscreen.Reason.BLOBS, chrome.offscreen.Reason.WORKERS],
      justification: 'Make blob URLs for files the agent saves, and wait for Telegram messages',
    });
  });
}

/** `user` is done with the document: it closes if nobody else needs it. */
export function releaseOffscreen(user: OffscreenUser): Promise<void> {
  claims.delete(user);
  return inTurn(async () => {
    if (claims.size || !(await hasOffscreen())) return;
    const answer = (await chrome.runtime.sendMessage({ target: 'offscreen', type: 'in-use' }).catch(() => null)) as {
      inUse?: boolean;
    } | null;
    if (!answer?.inUse && !claims.size) await chrome.offscreen.closeDocument().catch(() => undefined);
  });
}
