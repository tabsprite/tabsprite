// Free start on a Mac with Apple silicon: a Google account and no API key. The user installs the local host, then one
// button does the rest.
import { useEffect, useRef, useState } from 'react';
import { ANTIGRAVITY_PORT } from '@src/ui/antigravity';
import type { AntigravityCommand, AntigravityReply } from '@src/ui/antigravity';
import { HOST_PACKAGE } from '@src/ui/chatgpt';
import { Button, Notice } from '@src/ui/components';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { STORE_ID } from '../../../packages/bridge-protocol/store';
import { startWithGoogle } from './google-start';
import type { GoogleOp, GoogleProblem } from './google-start';
import { SettingsCard } from './SettingsCard';

const DOING: Record<GoogleOp, MessageKey> = {
  status: 'chatgpt.waiting',
  install: 'antigravity.installing',
  signIn: 'antigravity.signingIn',
  models: 'antigravity.listing',
};
const LINK = 'text-nb-link underline';

function problemText(problem: GoogleProblem | 'permission'): MessageKey {
  if (problem === 'permission' || problem === 'reload') return `chatgpt.${problem}`;
  return problem === 'host' ? 'google.host' : `antigravity.${problem}`;
}

export function GoogleStartCard({ onKey }: { onKey: () => void }) {
  const active = useRef<chrome.runtime.Port | null>(null);
  const [doing, setDoing] = useState<GoogleOp>();
  const [problem, setProblem] = useState<GoogleProblem | 'permission'>();
  const [ready, setReady] = useState(false);
  // Closing the port also stops a download or a sign-in that is under way.
  const close = () => {
    active.current?.disconnect();
    active.current = null;
  };
  useEffect(() => close, []);

  const ask = (op: GoogleOp) =>
    new Promise<AntigravityReply>(resolve => {
      setDoing(op);
      const port = chrome.runtime.connect({ name: ANTIGRAVITY_PORT });
      active.current = port;
      port.onMessage.addListener((reply: AntigravityReply) => {
        if (active.current !== port) return;
        close();
        resolve(reply);
      });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (active.current !== port) return;
        active.current = null;
        resolve({ type: 'error', reason: 'failed' });
      });
      port.postMessage({ op } satisfies AntigravityCommand);
    });
  const start = async () => {
    setProblem(undefined);
    setReady(false);
    // First, while the click still counts as the user's gesture.
    const granted = await chrome.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false);
    if (!granted) return setProblem('permission');
    const failed = await startWithGoogle(ask);
    setDoing(undefined);
    setProblem(failed);
    setReady(!failed);
  };
  const cancel = () => {
    close();
    setDoing(undefined);
  };

  return (
    <SettingsCard title={t('google.title')} description={t('google.about')} className="flex flex-col gap-4">
      <Notice>
        <p>{t('antigravity.data')}</p>
        <p className="mt-2">
          {t('antigravity.terms')}{' '}
          <a href="https://antigravity.google/terms" target="_blank" rel="noreferrer" className="underline">
            {t('antigravity.termsLink')}
          </a>
        </p>
      </Notice>
      <ol className="flex list-decimal flex-col gap-4 pl-5">
        <li>
          <p>{t('google.install')}</p>
          <a href={HOST_PACKAGE} className={LINK}>
            {t('chatgpt.download')}
          </a>
          {chrome.runtime.id !== STORE_ID && (
            <details className="mt-1 text-sm text-nb-muted">
              <summary className="cursor-pointer">{t('google.unpacked')}</summary>
              <p className="mt-1">{t('chatgpt.unpacked')}</p>
              <code className="mt-1 block select-all break-all">
                {`"$HOME/Library/Application Support/TabSprite/NativeHost/tabsprite-host" --install ${chrome.runtime.id}`}
              </code>
            </details>
          )}
        </li>
        <li>
          <p>{t('google.signIn')}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="primary" disabled={!!doing} onClick={() => void start()}>
              {t('google.start')}
            </Button>
            {doing && <Button onClick={cancel}>{t('common.cancel')}</Button>}
            {problem === 'reload' && <Button onClick={() => chrome.runtime.reload()}>{t('chatgpt.reloadNow')}</Button>}
          </div>
        </li>
      </ol>
      <div role="status">
        {doing ? (
          t(DOING[doing])
        ) : ready ? (
          <Notice tone="ok">{t('google.ready')}</Notice>
        ) : problem ? (
          <Notice tone="warn">{t(problemText(problem))}</Notice>
        ) : null}
      </div>
      <p className="border-t border-nb-border pt-4 text-sm text-nb-muted">
        {t('google.other')}{' '}
        <button type="button" className={LINK} onClick={onKey}>
          {t('google.useKey')}
        </button>
      </p>
    </SettingsCard>
  );
}
