// `agy` gives up a sign-in when Google wants the account verified first. Once that is done, the page signs in again.
import { useEffect, useRef } from 'react';

const DONE = 'https://developers.google.com/gemini-code-assist/auth/auth_success';
/** Google can ask again right away. Going on by itself then would open one page after another. */
const PAUSE = 60_000;

/** Calls `onVerified` when a tab reaches the page Google ends the verification on. Returns how to stop. */
export function watchVerification(onVerified: () => void) {
  const listener = (_: number, change: { url?: string }) => {
    if (!change.url?.startsWith(DONE)) return;
    stop();
    onVerified();
  };
  const stop = () => chrome.tabs.onUpdated.removeListener(listener);
  chrome.tabs.onUpdated.addListener(listener);
  return stop;
}

/** Signs in again after the verification that `waiting` stands for. */
export function useVerified(waiting: boolean, signIn: () => void) {
  const last = useRef(-PAUSE);
  const latest = useRef(signIn);
  useEffect(() => {
    latest.current = signIn;
  });
  useEffect(() => {
    if (!waiting) return;
    return watchVerification(() => {
      if (performance.now() - last.current < PAUSE) return;
      last.current = performance.now();
      latest.current();
    });
  }, [waiting]);
}
