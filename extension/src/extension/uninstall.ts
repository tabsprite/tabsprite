// The page Chrome opens after the extension is removed. TabSprite has none: upstream's is a form that goes to the
// Nanobrowser team, so the address is empty, which opens no page.
export const UNINSTALL_FORM = '';

/** Sets the page at worker start. */
export function setUninstallPage(): void {
  void chrome.runtime.setUninstallURL(UNINSTALL_FORM).catch(error => console.error('[uninstall] page not set', error));
}
