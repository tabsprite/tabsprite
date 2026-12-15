// Settings → Telegram control: connects the user's own bot with its token, pairs it with their Telegram account, and
// disconnects it. The worker makes every change; this page reads the stored state and never shows the token.
import { useEffect, useState } from 'react';
import { Button, Field, Input, Notice } from '@src/ui/components';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import { TELEGRAM_REQUEST, telegramStorage } from '@src/telegram/store';
import type { TelegramReply, TelegramRequest, TelegramState } from '@src/telegram/store';
import { SettingsCard, SettingsRow } from './SettingsCard';

/** Sends the worker a request, and tells whether one is on its way and how the last one failed. */
function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Extract<TelegramReply, { ok: false }>['error'] | null>(null);
  const send = async (request: TelegramRequest): Promise<boolean> => {
    setBusy(true);
    setError(null);
    const reply = (await chrome.runtime.sendMessage({ type: TELEGRAM_REQUEST, request }).catch(() => undefined)) as
      TelegramReply | undefined;
    setBusy(false);
    if (!reply?.ok) setError(reply?.error ?? 'failed');
    return !!reply?.ok;
  };
  return { busy, send, failure: error ? <Notice tone="error">{t(`telegram.failed.${error}`)}</Notice> : null };
}

type Request = ReturnType<typeof useRequest>;

function ConnectCard({ busy, send, failure }: Request) {
  const [token, setToken] = useState('');
  return (
    <SettingsCard title={t('telegram.title')} description={t('telegram.description')}>
      <form
        className="flex flex-col gap-4"
        onSubmit={e => {
          e.preventDefault();
          void send({ op: 'connect', token }).then(ok => {
            if (ok) setToken('');
          });
        }}>
        <Field label={t('telegram.token')} hint={t('telegram.howTo')}>
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={e => setToken(e.target.value)}
          />
        </Field>
        {failure}
        <Button className="self-start" variant="primary" type="submit" disabled={busy || !token.trim()}>
          {busy ? t('telegram.connecting') : t('telegram.connect')}
        </Button>
      </form>
    </SettingsCard>
  );
}

function PairCard({ state, busy, send, failure }: Request & { state: TelegramState }) {
  const expiresAt = state.pairing?.expiresAt ?? 0;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expiresAt - Date.now()) + 100);
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const { username } = state.bot;
  const code = state.pairing?.code ?? '';
  return (
    <SettingsCard
      title={t('telegram.pairTitle')}
      description={t('telegram.pairHint', { bot: username })}
      className="flex flex-col gap-4">
      {expiresAt > now ? (
        <code className="select-all self-start rounded-lg bg-nb-surface px-3 py-2 text-sm">/start {code}</code>
      ) : (
        <Notice tone="warn">{t('telegram.expired')}</Notice>
      )}
      {failure}
      <div className="flex flex-wrap gap-2">
        {expiresAt > now ? (
          <Button
            variant="primary"
            onClick={() =>
              void chrome.tabs.create({ url: `https://t.me/${username}?start=${encodeURIComponent(code)}` })
            }>
            {t('telegram.open')}
          </Button>
        ) : (
          <Button variant="primary" disabled={busy} onClick={() => void send({ op: 'new-code' })}>
            {t('telegram.newCode')}
          </Button>
        )}
        <Button disabled={busy} onClick={() => void send({ op: 'disconnect' })}>
          {t('telegram.disconnect')}
        </Button>
      </div>
    </SettingsCard>
  );
}

function ConnectedCard({ state, busy, send, failure }: Request & { state: TelegramState }) {
  return (
    <SettingsCard title={t('telegram.title')} description={t('telegram.description')} className="flex flex-col gap-4">
      {state.problem ? <Notice tone="error">{t(`telegram.problem.${state.problem}`)}</Notice> : null}
      <SettingsRow
        label={t('telegram.connected', { bot: state.bot.username })}
        description={state.owner ? t('telegram.connectedHint', { owner: state.owner.name }) : undefined}>
        {state.problem === 'conflict' ? (
          <Button disabled={busy} onClick={() => void send({ op: 'retry' })}>
            {t('telegram.retry')}
          </Button>
        ) : null}
        <Button variant="danger" disabled={busy} onClick={() => void send({ op: 'disconnect' })}>
          {t('telegram.disconnect')}
        </Button>
      </SettingsRow>
      {failure}
    </SettingsCard>
  );
}

export function TelegramSection() {
  const state = useStorage(telegramStorage, null);
  const request = useRequest();
  return (
    <div className="flex flex-col gap-6">
      <h2 className="sr-only">{t('settings.nav.telegram')}</h2>
      {!state ? (
        <ConnectCard {...request} />
      ) : state.owner || state.problem ? (
        <ConnectedCard state={state} {...request} />
      ) : (
        <PairCard state={state} {...request} />
      )}
      <Notice tone="warn">{t('telegram.risk')}</Notice>
    </div>
  );
}
