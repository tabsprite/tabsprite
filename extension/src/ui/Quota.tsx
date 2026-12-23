// How much of one provider's quota is used, for Settings → Usage and the side panel. Only `agy` reports it; the others
// get a link to the page where the provider shows it.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProviderKind } from '@src/llm';
import type { ProviderConfig } from '@src/store/settings';
import { LOCAL_KINDS } from '@src/store/settings';
import { QUOTA_PORT } from './antigravity';
import type { QuotaLimit, QuotaReply } from './antigravity';
import { currentLanguage, t } from './i18n';

const PAGES: Partial<Record<ProviderKind, string>> = {
  chatgpt: 'https://chatgpt.com/settings/usage',
  gemini: 'https://aistudio.google.com/rate-limit',
  openai: 'https://platform.openai.com/usage',
  anthropic: 'https://platform.claude.com/usage',
  openrouter: 'https://openrouter.ai/activity',
};
const LINK = 'text-nb-link underline';
/** `agy` answers in about 3 seconds, but now and then takes a minute. */
const SLOW_MS = 10_000;

export function Meter({ label, value, low = false }: { label: string; value: number; low?: boolean }) {
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      className="h-1.5 overflow-hidden rounded-full bg-nb-border">
      <div className={`h-full ${low ? 'bg-amber-500' : 'bg-nb-accent'}`} style={{ width: `${value * 100}%` }} />
    </div>
  );
}

function Limit({ limit }: { limit: QuotaLimit }) {
  const label = t(`usage.${limit.window}`);
  const time =
    limit.resetsAt &&
    new Intl.DateTimeFormat(currentLanguage().replace('_', '-'), {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(limit.resetsAt));
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between gap-2">
        <span>{label}</span>
        {/* Rounded up, so that only an untouched limit says 0% and a used up one never looks usable. */}
        <span>{t('usage.used', { percent: 100 - Math.floor(limit.remaining * 100) })}</span>
      </div>
      <Meter label={label} value={1 - limit.remaining} low={limit.remaining < 0.2} />
      {time ? <span className="text-nb-muted">{t('usage.resets', { time })}</span> : null}
    </div>
  );
}

/** Shown until the answer comes. After a while it offers to ask again, and still takes a late answer. */
function Reading({ onRetry }: { onRetry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (slow) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [slow]);
  return (
    <div className="flex flex-col gap-2">
      <p role="status">{t(slow ? 'usage.slow' : 'usage.reading')}</p>
      {slow ? (
        <button
          type="button"
          className={`self-start ${LINK}`}
          onClick={() => {
            setSlow(false);
            onRetry();
          }}>
          {t('usage.retry')}
        </button>
      ) : null}
    </div>
  );
}

function AgyQuota() {
  const [reply, setReply] = useState<QuotaReply>();
  const active = useRef<chrome.runtime.Port>();
  const read = useCallback(() => {
    active.current?.disconnect();
    setReply(undefined);
    const port = chrome.runtime.connect({ name: QUOTA_PORT });
    active.current = port;
    const finish = (value: QuotaReply) => {
      if (active.current !== port) return;
      active.current = undefined;
      port.disconnect();
      setReply(value);
    };
    port.onMessage.addListener(finish);
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      finish({ type: 'error', reason: 'failed' });
    });
    port.postMessage({});
  }, []);
  useEffect(() => {
    read();
    return () => {
      const port = active.current;
      active.current = undefined;
      port?.disconnect();
    };
  }, [read]);
  if (!reply) return <Reading onRetry={read} />;
  return (
    <div className="flex flex-col gap-2">
      {reply.type === 'error' ? (
        <p role="status">{t(`usage.${reply.reason}`)}</p>
      ) : reply.limits.length ? (
        <>
          {reply.limits.map(limit => (
            <Limit key={limit.window} limit={limit} />
          ))}
          <p className="text-nb-muted">{t('usage.shared')}</p>
        </>
      ) : (
        <p role="status">{t('usage.noLimits')}</p>
      )}
      <button type="button" className={`self-start ${LINK}`} onClick={read}>
        {t('usage.refresh')}
      </button>
    </div>
  );
}

export function Quota({ provider }: { provider: ProviderConfig }) {
  if (provider.kind === 'antigravity') return <AgyQuota />;
  if (LOCAL_KINDS.has(provider.kind)) return <p className="text-nb-muted">{t('usage.local')}</p>;
  const page = provider.baseUrl ? undefined : PAGES[provider.kind];
  if (!page) return <p className="text-nb-muted">{t('usage.elsewhere')}</p>;
  return (
    <p>
      <span className="text-nb-muted">{t(provider.kind === 'chatgpt' ? 'usage.chatgptHint' : 'usage.siteHint')}</span>{' '}
      <a href={page} target="_blank" rel="noreferrer" className={LINK}>
        {t('usage.site')}
      </a>
    </p>
  );
}
