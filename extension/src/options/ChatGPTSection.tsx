import { useEffect, useRef, useState } from 'react';
import { Button, Field, Notice, Select } from '@src/ui/components';
import { byPrice, planRoles } from '@src/llm/plan';
import { CHATGPT_PORT, HOST_PACKAGE } from '@src/ui/chatgpt';
import type { PlanCommand, PlanReply } from '@src/ui/chatgpt';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { STORE_ID } from '../../../packages/bridge-protocol/store';
import { DefaultModelLink } from './PlanStart';
import { SettingsCard } from './SettingsCard';

type Status = Extract<PlanReply, { type: 'status' }>['status'];
type Models = Extract<PlanReply, { type: 'models' }>['models'];
const WELCOME = 'tabsprite.chatgpt.welcome';

export function ChatGPTSection() {
  const active = useRef<chrome.runtime.Port | null>(null);
  const welcome = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [hostVersion, setHostVersion] = useState<string>();
  const [status, setStatus] = useState<Status>();
  const [registered, setRegistered] = useState(false);
  const [models, setModels] = useState<Models>([]);
  const [model, setModel] = useState('');
  const [notice, setNotice] = useState<MessageKey>();
  // Signing in is remembered by the host, so ask it on opening once the user has allowed the connection.
  useEffect(() => {
    let open = true;
    void chrome.permissions.contains({ permissions: ['nativeMessaging'] }).then(granted => {
      if (open && granted && !active.current) send({ op: 'status' });
    });
    return () => {
      open = false;
      active.current?.disconnect();
      active.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on opening
  }, []);

  function cancel() {
    active.current?.disconnect();
    active.current = null;
    setBusy(false);
  }
  function disconnected() {
    setStatus(undefined);
    setHostVersion(undefined);
    setModels([]);
    setModel('');
  }
  function send(cmd: PlanCommand) {
    setBusy(true);
    setNotice(undefined);
    const port = chrome.runtime.connect({ name: CHATGPT_PORT });
    active.current = port;
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (active.current !== port) return;
      active.current = null;
      disconnected();
      setNotice('chatgpt.host');
      setBusy(false);
    });
    port.onMessage.addListener((reply: PlanReply) => {
      if (active.current !== port) return;
      cancel();
      switch (reply.type) {
        case 'error':
          if (reply.reason === 'host' || reply.reason === 'update') disconnected();
          setNotice(`chatgpt.${reply.reason}`);
          break;
        case 'status':
          setHostVersion(reply.hostVersion);
          setStatus(reply.status);
          setRegistered(reply.registered);
          setModels([]);
          if (reply.status.signedIn) {
            if (reply.status.canInfer) {
              void chrome.storage.local.get(WELCOME).then(saved => {
                if (!saved[WELCOME] && welcome.current && !welcome.current.open) {
                  welcome.current.showModal();
                  void chrome.storage.local.set({ [WELCOME]: true });
                }
              });
              send({ op: 'models', accountRef: reply.status.accountRef });
            } else setNotice('chatgpt.grant');
          }
          break;
        case 'models':
          setModels(byPrice(reply.models, m => m.slug));
          setModel([...planRoles(reply.models.map(m => m.slug)).keys()][0] ?? reply.models[0]?.slug ?? '');
          if (!reply.models.length) setNotice('chatgpt.empty');
          break;
        case 'passed':
          setNotice('chatgpt.passed');
          break;
        case 'signedOut':
          setStatus({ signedIn: false });
          setModels([]);
          if (!reply.confirmed) setNotice('chatgpt.unconfirmed');
          break;
      }
    });
    port.postMessage(cmd);
  }
  async function connect() {
    setBusy(true);
    const granted = await chrome.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false);
    if (granted) send({ op: 'status' });
    else {
      disconnected();
      setNotice('chatgpt.permission');
      setBusy(false);
    }
  }

  const roles = planRoles(models.map(m => m.slug));
  return (
    <SettingsCard title={t('chatgpt.title')} description={t('chatgpt.about')} className="flex flex-col gap-4">
      <dialog
        ref={welcome}
        aria-label={t('chatgpt.title')}
        className="max-w-md rounded-xl bg-nb-bg p-6 text-nb-fg backdrop:bg-black/40">
        <h3 className="mb-2 text-lg font-semibold">{t('chatgpt.using')}</h3>
        <p>{t('chatgpt.credits')}</p>
        <Button variant="primary" className="mt-4" onClick={() => welcome.current?.close()}>
          {t('chatgpt.ok')}
        </Button>
      </dialog>
      {hostVersion && <Notice tone="ok">{t('chatgpt.connected', { version: hostVersion })}</Notice>}
      <Notice>
        {t('chatgpt.credits')}{' '}
        <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer" className="underline">
          {t('chatgpt.usage')}
        </a>
      </Notice>
      {status?.signedIn && <p>{status.accountLabel}</p>}
      {status?.signedIn && models.length > 0 && (
        <>
          <Notice tone="ok">{t('chatgpt.ready')}</Notice>
          <DefaultModelLink />
          <Field label={t('models.model')} hint={t('chatgpt.testHint')}>
            <Select value={model} disabled={busy} onChange={e => setModel(e.target.value)}>
              {models.map(m => (
                <option key={m.slug} value={m.slug}>
                  {m.display_name}
                  {roles.has(m.slug) ? ` · ${t(`chatgpt.role.${roles.get(m.slug)!}`)}` : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            variant="primary"
            className="self-start"
            disabled={busy || !model}
            onClick={() => send({ op: 'probe', accountRef: status.accountRef, model })}>
            {t('chatgpt.test')}
          </Button>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void connect()}>
          {t(status ? 'chatgpt.refresh' : 'chatgpt.connect')}
        </Button>
        {status && (!status.signedIn || !status.canInfer) && (
          <Button variant="primary" disabled={busy} onClick={() => send({ op: 'signIn' })}>
            {t('chatgpt.signIn')}
          </Button>
        )}
        {status && !status.signedIn && registered && (
          <Button disabled={busy} onClick={() => send({ op: 'signInOther' })}>
            {t('chatgpt.otherAccount')}
          </Button>
        )}
        {status?.signedIn && (
          <Button disabled={busy} onClick={() => send({ op: 'signOut', accountRef: status.accountRef })}>
            {t('chatgpt.signOut')}
          </Button>
        )}
        {notice === 'chatgpt.reload' && (
          <Button onClick={() => chrome.runtime.reload()}>{t('chatgpt.reloadNow')}</Button>
        )}
        {busy && active.current && <Button onClick={cancel}>{t('common.cancel')}</Button>}
      </div>
      <div role="status">
        {busy
          ? t('chatgpt.waiting')
          : notice && <Notice tone={notice === 'chatgpt.passed' ? 'ok' : 'warn'}>{t(notice)}</Notice>}
      </div>
      {/* Below the buttons and the notice that points here; open until a host answers. */}
      <details open={!hostVersion} className="rounded-lg border border-nb-border p-3 text-sm">
        <summary className="cursor-pointer font-medium">{t('chatgpt.install')}</summary>
        <p className="my-3 text-nb-muted">{t('chatgpt.steps')}</p>
        <a href={HOST_PACKAGE} className="text-nb-link underline">
          {t('chatgpt.download')}
        </a>
        {chrome.runtime.id !== STORE_ID && (
          <>
            <p className="mt-3 text-nb-muted">{t('chatgpt.unpacked')}</p>
            <code className="mt-2 block select-all break-all">
              {`"$HOME/Library/Application Support/TabSprite/NativeHost/tabsprite-host" --install ${chrome.runtime.id}`}
            </code>
          </>
        )}
      </details>
    </SettingsCard>
  );
}
