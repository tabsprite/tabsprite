import { afterEach, expect, it, vi } from 'vitest';
import { watchVerification } from '../google-verified';

afterEach(() => vi.unstubAllGlobals());

it('goes on once, when Google has verified the account', () => {
  const listeners = new Set<(id: number, change: { url?: string }) => void>();
  const onUpdated = {
    addListener: (l: (id: number, change: { url?: string }) => void) => listeners.add(l),
    removeListener: (l: (id: number, change: { url?: string }) => void) => listeners.delete(l),
  };
  vi.stubGlobal('chrome', { tabs: { onUpdated } });
  const go = (url?: string) => [...listeners].forEach(l => l(1, { url }));
  const verified = vi.fn();
  watchVerification(verified);
  const done = 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini';
  // The page to verify on names the last one in its own address.
  for (const url of [undefined, `https://accounts.google.com/v3/signin/continue?continue=${done}`]) go(url);
  expect(verified).not.toHaveBeenCalled();
  go(`${done}?hl=en`);
  go(done);
  expect(verified).toHaveBeenCalledOnce();
  watchVerification(verified)();
  go(done);
  expect(verified).toHaveBeenCalledOnce();
});
