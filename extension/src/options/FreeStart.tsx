// Free start, on the welcome page and, until there is a model, in Settings → Providers: signing in with Google where the
// local host runs, a free Gemini key elsewhere or for those who prefer it.
import { useState } from 'react';
import { providersStorage } from '@src/store/settings';
import type { ProviderConfig } from '@src/store/settings';
import { Button, Notice } from '@src/ui/components';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { FREE_GEMINI, startFree } from './free-start';
import type { FreeStart as Outcome } from './free-start';
import { KeyInput } from './ProvidersSection';
import { GoogleStartCard } from './GoogleStart';
import { useAppleSilicon } from './PlanStart';
import { SettingsCard } from './SettingsCard';

const KEY_PAGE = 'https://aistudio.google.com/apikey';
const TERMS = 'https://ai.google.dev/gemini-api/terms';
const NONE: ProviderConfig[] = [];

/** `then` says what to do once it works: the welcome page has another step, Settings does not. */
export function FreeStart({ then }: { then: MessageKey }) {
  const appleSilicon = useAppleSilicon();
  const [withKey, setWithKey] = useState(false);
  if (appleSilicon === undefined) return null;
  if (appleSilicon && !withKey) return <GoogleStartCard then={then} onKey={() => setWithKey(true)} />;
  return <KeyStartCard then={then} onGoogle={appleSilicon ? () => setWithKey(false) : undefined} />;
}

/** What Google does with the data first, then two steps: making a free Gemini key and pasting it. */
function KeyStartCard({ then, onGoogle }: { then: MessageKey; onGoogle?: () => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();

  const start = async () => {
    if (busy || !key.trim()) return;
    setBusy(true);
    setOutcome(undefined);
    try {
      setOutcome(await startFree(key));
    } catch (error) {
      setOutcome({ ok: false, reason: 'other', message: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsCard title={t('free.title')} description={t('free.about')} className="flex flex-col gap-4">
      <Notice tone="warn">
        <p>{t('free.data')}</p>
        <p className="mt-2">
          {t('free.terms')}{' '}
          <a href={TERMS} target="_blank" rel="noreferrer" className="underline">
            {t('free.termsLink')}
          </a>
        </p>
      </Notice>
      <ol className="flex list-decimal flex-col gap-4 pl-5">
        <li>
          <p>{t('free.make')}</p>
          <a href={KEY_PAGE} target="_blank" rel="noreferrer" className="text-nb-link underline">
            {t('free.open')}
          </a>
        </li>
        <li>
          <p>{t('free.paste')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <KeyInput
              label={t('free.key')}
              className="w-72 max-w-full"
              value={key}
              onChange={setKey}
              onKeyDown={e => {
                if (e.key === 'Enter') void start();
              }}
            />
            <Button variant="primary" disabled={busy || !key.trim()} onClick={() => void start()}>
              {t(busy ? 'models.testing' : 'free.start')}
            </Button>
          </div>
          <p className="mt-2 text-sm text-nb-muted">{t('models.keysNote')}</p>
        </li>
      </ol>
      <div role="status">
        {outcome?.ok ? (
          <Notice tone="ok">{`${t('free.ready', { model: outcome.model })} ${t(then)}`}</Notice>
        ) : outcome ? (
          <Notice tone="error">
            {outcome.reason === 'other' ? outcome.message : t(`free.${outcome.reason}Problem`, { model: FREE_GEMINI })}
          </Notice>
        ) : null}
      </div>
      {onGoogle && (
        <p className="border-t border-nb-border pt-4 text-sm text-nb-muted">
          {t('free.other')}{' '}
          <button type="button" className="text-nb-link underline" onClick={onGoogle}>
            {t('free.useGoogle')}
          </button>
        </p>
      )}
    </SettingsCard>
  );
}

/** The card in Settings, while no provider has a model; one that was there when the page opened stays to say it worked. */
export function FreeStartSetting() {
  const providers = useStorage(providersStorage, NONE);
  const [shown, setShown] = useState(false);
  const empty = providersStorage.getSnapshot() !== null && !providers.some(p => p.models.length);
  if (empty && !shown) setShown(true);
  return empty || shown ? <FreeStart then="free.thenUse" /> : null;
}
