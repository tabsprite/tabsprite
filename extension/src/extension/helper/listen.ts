// One port of the settings page, or of another page of ours that is allowed, carries one command to the helper and one reply back. Closing it cancels the command.
import type { z } from 'zod';
import { BridgeError } from '../../../../packages/bridge-protocol/index';

export function listen<C, R extends object>(
  name: string,
  command: z.ZodType<C>,
  execute: (cmd: C, signal: AbortSignal) => Promise<R>,
  failure: (error: unknown) => R,
  pages = ['/options.html'],
) {
  async function guarded(cmd: C, signal: AbortSignal) {
    if (!(await chrome.permissions.contains({ permissions: ['nativeMessaging'] })))
      throw new BridgeError('unavailable');
    // A worker that started before the permission was granted can lack the function until the extension reloads.
    if (typeof chrome.runtime.connectNative !== 'function') return { type: 'error', reason: 'reload' };
    return execute(cmd, signal);
  }
  const allowed = pages.map(page => chrome.runtime.getURL(page));
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== name) return;
    if (
      port.sender?.id !== chrome.runtime.id ||
      !allowed.includes(port.sender.url?.split(/[?#]/)[0] ?? '') ||
      (port.sender.frameId !== undefined && port.sender.frameId !== 0)
    ) {
      port.disconnect();
      return;
    }
    const controller = new AbortController();
    port.onDisconnect.addListener(() => controller.abort());
    let started = false;
    port.onMessage.addListener((value: unknown) => {
      const parsed = command.safeParse(value);
      if (started || !parsed.success) {
        controller.abort();
        port.disconnect();
        return;
      }
      started = true;
      void guarded(parsed.data, controller.signal)
        .catch(failure)
        .then(reply => {
          if (!controller.signal.aborted) port.postMessage(reply);
        })
        .catch(() => controller.abort());
    });
  });
}
