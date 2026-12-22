import { useEffect, useRef, useState } from 'react';
import { ANTIGRAVITY_PORT } from '@src/ui/antigravity';
import type { AntigravityCommand, AntigravityReply } from '@src/ui/antigravity';
import { Button, Notice } from '@src/ui/components';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { SettingsCard } from './SettingsCard';

type Op = AntigravityCommand['op'];
type Status = Extract<AntigravityReply, { type: 'status' }>['status'];
const WAITING: Record<Op, MessageKey> = {
  status: 'chatgpt.waiting',
  install: 'antigravity.installing',
  signIn: 'antigravity.signingIn',
};

export function AntigravitySection() {
  const active = useRef<chrome.runtime.Port | null>(null);
  const [busy, setBusy] = useState<Op>();
  const [status, setStatus] = useState<Status>();
  const [notice, setNotice] = useState<MessageKey>();
  useEffect(() => {
    let open = true;
    void chrome.permissions.contains({ permissions: ['nativeMessaging'] }).then(granted => {
      if (open && granted && !active.current) send('status');
    });
    return () => {
      open = false;
      active.current?.disconnect();
      active.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on opening
  }, []);

  // Closing the port also stops a download or a sign-in that is under way.
  function cancel() {
    active.current?.disconnect();
    active.current = null;
    setBusy(undefined);
  }
  function send(op: Op) {
    setBusy(op);
    setNotice(undefined);
    const port = chrome.runtime.connect({ name: ANTIGRAVITY_PORT });
    active.current = port;
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (active.current !== port) return;
      cancel();
      setNotice('antigravity.failed');
    });
    port.onMessage.addListener((reply: AntigravityReply) => {
      if (active.current !== port) return;
      cancel();
      if (reply.type === 'status') setStatus(reply.status);
      else {
        if (reply.reason === 'host') setStatus(undefined);
        setNotice(reply.reason === 'reload' ? 'chatgpt.reload' : `antigravity.${reply.reason}`);
      }
    });
    port.postMessage({ op } satisfies AntigravityCommand);
  }
  async function check() {
    const granted = await chrome.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false);
    if (granted) send('status');
    else setNotice('chatgpt.permission');
  }

  return (
    <SettingsCard title={t('antigravity.title')} description={t('antigravity.about')} className="flex flex-col gap-4">
      <Notice>
        {t('antigravity.terms')}{' '}
        <a href="https://antigravity.google/terms" target="_blank" rel="noreferrer" className="underline">
          {t('antigravity.termsLink')}
        </a>
      </Notice>
      {status?.installed === false && (
        <>
          <p>{t('antigravity.missing')}</p>
          <p className="text-sm text-nb-muted">{t('antigravity.installHint')}</p>
        </>
      )}
      {status?.installed && (
        <Notice tone={status.signedIn ? 'ok' : undefined}>
          {t(status.signedIn ? 'antigravity.ready' : 'antigravity.installed', { version: status.version })}
        </Notice>
      )}
      {status?.installed && !status.signedIn && <p className="text-sm text-nb-muted">{t('antigravity.signInHint')}</p>}
      <div className="flex flex-wrap gap-2">
        {status?.installed === false && (
          <Button variant="primary" disabled={!!busy} onClick={() => send('install')}>
            {t('antigravity.install')}
          </Button>
        )}
        {status?.installed && !status.signedIn && (
          <Button variant="primary" disabled={!!busy} onClick={() => send('signIn')}>
            {t('antigravity.signIn')}
          </Button>
        )}
        <Button disabled={!!busy} onClick={() => void check()}>
          {t(status ? 'chatgpt.refresh' : 'antigravity.check')}
        </Button>
        {notice === 'chatgpt.reload' && (
          <Button onClick={() => chrome.runtime.reload()}>{t('chatgpt.reloadNow')}</Button>
        )}
        {busy && <Button onClick={cancel}>{t('common.cancel')}</Button>}
      </div>
      <div role="status">{busy ? t(WAITING[busy]) : notice && <Notice tone="warn">{t(notice)}</Notice>}</div>
      {notice === 'antigravity.host' && (
        <a href="#chatgpt" className="text-nb-link underline">
          {t('antigravity.hostLink')}
        </a>
      )}
    </SettingsCard>
  );
}
