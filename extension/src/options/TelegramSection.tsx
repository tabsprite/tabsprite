// Settings → Telegram: connects the user's own bot with its token, pairs it with their Telegram account, and
// disconnects it. The worker makes every change; this page reads the stored state and never shows the token.
import { useCallback, useEffect, useState } from 'react';
import { encode } from 'uqr';
import { Button, Field, Input, Notice, Switch } from '@src/ui/components';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import { PAIRING_URL } from '@src/telegram/pairing';
import type { QrView } from '@src/telegram/pairing';
import { TELEGRAM_REQUEST, telegramStorage } from '@src/telegram/store';
import type { TelegramReply, TelegramRequest, TelegramState } from '@src/telegram/store';
import { SettingsCard, SettingsRow } from './SettingsCard';

const ask = async (request: TelegramRequest): Promise<TelegramReply | undefined> =>
  (await chrome.runtime.sendMessage({ type: TELEGRAM_REQUEST, request }).catch(() => undefined)) as
    TelegramReply | undefined;

/** Sends the worker a request, and tells whether one is on its way and how the last one failed. */
function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Extract<TelegramReply, { ok: false }>['error'] | null>(null);
  const send = async (request: TelegramRequest): Promise<boolean> => {
    setBusy(true);
    setError(null);
    const reply = await ask(request);
    setBusy(false);
    if (!reply?.ok) setError(reply?.error ?? 'failed');
    return !!reply?.ok;
  };
  return { busy, send, failure: error ? <Notice tone="error">{t(`telegram.failed.${error}`)}</Notice> : null };
}

type Request = ReturnType<typeof useRequest>;

function TokenForm({ busy, send, failure }: Request) {
  const [token, setToken] = useState('');
  return (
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
  );
}

/** A QR code, dark on white in both themes so every camera reads it. */
function QrCode({ text }: { text: string }) {
  const { size, data } = encode(text, { border: 4 });
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : []))).join('');
  return (
    <svg
      role="img"
      aria-label={t('telegram.qr.label')}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="size-56 shrink-0 rounded-lg">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

const LOOK_EVERY_MS = 3_000;

/** The code being shown. The worker keeps it, so a page that is opened again goes on with it. */
function useQr() {
  const [qr, setQr] = useState<QrView | null>(null);
  const [expired, setExpired] = useState(false);
  const look = useCallback(async () => {
    const reply = await ask({ op: 'qr-poll' });
    if (reply?.ok) setQr(reply.qr ?? null);
    return reply;
  }, []);
  useEffect(() => {
    if (PAIRING_URL) void look();
  }, [look]);
  const waitingFor = qr && !qr.found ? qr.link : null;
  useEffect(() => {
    if (!waitingFor) return;
    let left = false;
    let timer: ReturnType<typeof setTimeout>;
    const again = () => {
      timer = setTimeout(async () => {
        const reply = await look();
        if (left) return;
        if (reply?.ok && !reply.qr) setExpired(true);
        else again();
      }, LOOK_EVERY_MS);
    };
    setExpired(false);
    again();
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [waitingFor, look]);
  return { qr, expired, look, clear: () => (setQr(null), setExpired(false)) };
}

function ConnectCard(request: Request) {
  const { busy, send, failure } = request;
  const { qr, expired, look, clear } = useQr();
  const token = <TokenForm {...request} failure={PAIRING_URL ? null : failure} />;
  const cancel = () => void send({ op: 'qr-cancel' }).then(clear);
  if (qr?.found)
    return (
      <SettingsCard
        title={t('telegram.qr.ask')}
        description={t('telegram.qr.askHint', qr.found)}
        className="flex flex-col gap-4">
        <strong className="break-words">{qr.found.owner}</strong>
        {failure}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void send({ op: 'qr-confirm' })}>
            {t('telegram.qr.yes')}
          </Button>
          <Button disabled={busy} onClick={cancel}>
            {t('telegram.qr.no')}
          </Button>
        </div>
      </SettingsCard>
    );
  return (
    <SettingsCard title={t('telegram.title')} description={t('telegram.description')} className="flex flex-col gap-4">
      {!PAIRING_URL ? (
        token
      ) : (
        <>
          {qr ? (
            <div className="flex flex-wrap items-center gap-4">
              <QrCode text={qr.link} />
              <div className="flex min-w-56 flex-1 flex-col gap-3 text-sm">
                <p>{t('telegram.qr.hint')}</p>
                <p role="status" className="text-nb-muted">
                  {t('telegram.qr.waiting')}
                </p>
                <p className="text-nb-muted">{t('telegram.qr.stuck')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => void chrome.tabs.create({ url: qr.link })}>{t('telegram.qr.here')}</Button>
                  <Button disabled={busy} onClick={cancel}>
                    {t('telegram.qr.cancel')}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {expired ? <Notice tone="warn">{t('telegram.expired')}</Notice> : null}
              <Button
                className="self-start"
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void send({ op: 'qr-start' }).then(ok => {
                    if (ok) void look();
                  })
                }>
                {t('telegram.qr.start')}
              </Button>
            </>
          )}
          {failure}
          <p className="text-sm text-nb-muted">{t('telegram.qr.trust')}</p>
          <details>
            <summary className="cursor-pointer text-sm font-medium">{t('telegram.qr.manual')}</summary>
            <div className="mt-4">{token}</div>
          </details>
        </>
      )}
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
        <Button onClick={() => void chrome.tabs.create({ url: `https://t.me/${state.bot.username}` })}>
          {t('telegram.open')}
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => void send({ op: 'disconnect' })}>
          {t('telegram.disconnect')}
        </Button>
      </SettingsRow>
      {state.owner ? (
        <SettingsRow label={t('telegram.pictures')} description={t('telegram.picturesHint')}>
          <Switch
            aria-label={t('telegram.pictures')}
            checked={state.pictures !== false}
            onChange={on => void send({ op: 'pictures', on })}
          />
        </SettingsRow>
      ) : null}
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
