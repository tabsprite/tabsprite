// The composer's context button: a ring that fills with the conversation's context. It opens the numbers behind it, the
// tokens the conversation used and how much of the provider's quota is used.
import { useEffect, useRef, useState } from 'react';
import { AGY } from '@src/llm/antigravity';
import { autoWindow, findModel } from '@src/store/settings';
import type { ProviderConfig } from '@src/store/settings';
import type { ModelRef } from '@src/store/types';
import { currentLanguage, t } from '@src/ui/i18n';
import type { DisplayEntry } from '@src/ui/protocol';
import { Meter, Quota } from '@src/ui/Quota';
import { agyContext, contextTokens, totalUsage } from '@src/ui/usage';

const AROUND = 2 * Math.PI * 6;

export function UsageMenu({
  entries,
  providers,
  model,
}: {
  entries: DisplayEntry[];
  providers: ProviderConfig[];
  model: ModelRef | null;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    // Escape closes this and never reaches the panel's Stop.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  const found = findModel(providers, model);
  if (!found) return null;
  const agy = found.provider.id === AGY;
  const size = found.model.overrides?.contextWindow ?? autoWindow(providers, model) ?? 0;
  const used = agy ? agyContext(entries) : contextTokens(entries);
  const share = used !== undefined && size ? Math.min(1, used / size) : undefined;
  const total = totalUsage(entries);
  const compact = new Intl.NumberFormat(currentLanguage().replace('_', '-'), {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  const filled = share === undefined ? '' : t('usage.filled', { percent: Math.round(share * 100) });
  const label = `${t('usage.button')}${filled ? `: ${filled}` : ''}`;
  return (
    <div
      ref={root}
      className="flex shrink-0"
      onBlur={e => {
        if (e.relatedTarget && !root.current?.contains(e.relatedTarget as Node)) setOpen(false);
      }}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="rounded-full p-1.5 text-nb-muted hover:bg-nb-surface hover:text-nb-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-nb-accent/40"
        onClick={() => setOpen(o => !o)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" strokeWidth="2.5" aria-hidden>
          <circle cx="8" cy="8" r="6" stroke="currentColor" opacity="0.3" />
          {share ? (
            <circle
              cx="8"
              cy="8"
              r="6"
              stroke="currentColor"
              strokeDasharray={`${share * AROUND} ${AROUND}`}
              transform="rotate(-90 8 8)"
            />
          ) : null}
        </svg>
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={t('usage.button')}
          className="absolute bottom-11 left-2 z-10 flex max-h-80 w-72 max-w-[calc(100%-1rem)] flex-col gap-3 overflow-y-auto rounded-xl border border-nb-border bg-nb-bg p-3 text-xs shadow-pop">
          <div className="flex flex-col gap-1">
            <div className="flex justify-between gap-2">
              <span className="font-medium">{t('usage.context')}</span>
              <span>{filled}</span>
            </div>
            {share !== undefined ? <Meter label={t('usage.context')} value={share} /> : null}
            <span className="text-nb-muted">
              {used === undefined
                ? t('usage.none', { window: compact.format(size) })
                : t('usage.of', { used: compact.format(used), window: compact.format(size) })}
            </span>
            {agy ? <span className="text-nb-muted">{t('usage.agyContext')}</span> : null}
          </div>
          {total.input ? (
            <div className="flex flex-col gap-1">
              <span className="font-medium">{t('usage.total')}</span>
              <span className="text-nb-muted">
                {t('usage.totalLine', {
                  input: compact.format(total.input),
                  cached: compact.format(total.cacheRead),
                  output: compact.format(total.output),
                })}
              </span>
            </div>
          ) : null}
          <div className="flex flex-col gap-1">
            <span className="font-medium">
              {t('usage.quota')} · {found.provider.name}
            </span>
            <Quota key={found.provider.id} provider={found.provider} />
          </div>
          <a
            href={chrome.runtime.getURL('/options.html#usage')}
            target="_blank"
            rel="noreferrer"
            className="self-start text-nb-link underline">
            {t('usage.all')}
          </a>
        </div>
      ) : null}
    </div>
  );
}
