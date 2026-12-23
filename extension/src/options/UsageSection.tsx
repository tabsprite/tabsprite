// Settings → Usage and context: how much of each provider's quota is used, and each model's context window.
import { autoWindow, providersStorage } from '@src/store/settings';
import type { ProviderConfig } from '@src/store/settings';
import { useStorage } from '@src/ui/hooks';
import { currentLanguage, t } from '@src/ui/i18n';
import { Quota } from '@src/ui/Quota';
import { SettingsCard } from './SettingsCard';

const NONE: ProviderConfig[] = [];

export function UsageSection() {
  const providers = useStorage(providersStorage, NONE).filter(p => p.models.length);
  const tokens = (n: number) => t('usage.tokens', { tokens: n.toLocaleString(currentLanguage().replace('_', '-')) });
  const empty = <p className="text-nb-muted">{t('usage.empty')}</p>;
  return (
    <section className="flex flex-col gap-6">
      <h2 className="sr-only">{t('usage.title')}</h2>
      <SettingsCard title={t('usage.quota')} description={t('usage.quotaHint')}>
        {providers.length ? (
          <ul className="flex flex-col gap-5">
            {providers.map(p => (
              <li key={p.id} className="flex flex-col gap-2 text-sm">
                <h4 className="text-base font-medium">{p.name}</h4>
                <Quota provider={p} />
              </li>
            ))}
          </ul>
        ) : (
          empty
        )}
      </SettingsCard>
      <SettingsCard title={t('usage.context')} description={t('usage.contextHint')}>
        {providers.length ? (
          <ul className="flex flex-col gap-2 text-sm">
            {providers.flatMap(p =>
              p.models.map(m => {
                const size = m.overrides?.contextWindow ?? autoWindow(providers, { providerId: p.id, model: m.name });
                return (
                  <li key={`${p.id}:${m.name}`} className="flex flex-wrap justify-between gap-x-4">
                    <span className="min-w-0 break-words">
                      {m.name} <span className="text-nb-muted">· {p.name}</span>
                    </span>
                    {size ? <span className="tabular-nums text-nb-muted">{tokens(size)}</span> : null}
                  </li>
                );
              }),
            )}
          </ul>
        ) : (
          empty
        )}
      </SettingsCard>
    </section>
  );
}
