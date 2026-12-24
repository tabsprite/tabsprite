// A picture of a tab for the remote control. It is taken through the layer like the agent's own screenshots, so
// password fields are painted over and blocked sites are refused.
import type { Controller, Session } from '@src/browser-control';
import { createAgentSession, layerPort } from './agent-session';
import type { PageBorder } from './border';

export type Capture =
  | { ok: true; image: Blob; url: string; title: string }
  /** `waiting`: the page waits for the user's answer, and is the user's until then. */
  | { ok: false; why: 'waiting' | 'failed' };

/** An action before it can keep the tab: a capture that had to wait longer is not taken any more. */
const TIMEOUT_MS = 20_000;

/** Telegram makes a JPEG of every photo anyway, and a PNG of a large screen can be over its limit. */
export async function toJpeg(base64: string, mimeType: string): Promise<Blob> {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}

/** Captures `tabId`, or the tab a run is working in when its session is given. */
export async function captureTab(
  controller: Controller,
  running: Session | undefined,
  tabId: number,
  blocked: string[],
  border: Pick<PageBorder, 'around'>,
): Promise<Capture> {
  const session = running ?? createAgentSession(controller, { urlPolicy: { allow: [], deny: [], blocked } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!running) await session.share(tabId);
    const tab = running?.activeTabId ?? tabId;
    const timeout = new AbortController();
    const result = await Promise.race([
      layerPort(session, border).call('screenshot', { tabId: tab }, timeout.signal),
      new Promise<null>(resolve => {
        timer = setTimeout(() => {
          timeout.abort();
          resolve(null);
        }, TIMEOUT_MS);
      }),
    ]);
    if (!result || result.error?.code === 'MODAL_PENDING') return { ok: false, why: 'waiting' };
    const data = result.data as { base64?: string; mimeType?: string } | undefined;
    if (!result.ok || !data?.base64) return { ok: false, why: 'failed' };
    const image = await toJpeg(data.base64, data.mimeType ?? 'image/png');
    const { url = '', title = '' } = await chrome.tabs.get(tab);
    return { ok: true, image, url, title };
  } catch (error) {
    console.warn('[capture]', error);
    return { ok: false, why: 'failed' };
  } finally {
    clearTimeout(timer);
    if (!running) await controller.closeSession(session);
  }
}
