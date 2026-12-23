// The ChatGPT plan on the welcome page: who can use theirs, and the way to its section in Settings.
import { useEffect, useState } from 'react';
import { t } from '@src/ui/i18n';
import { SettingsCard } from './SettingsCard';

/**
 * Whether this is a Mac with Apple silicon, the only computer the local host runs on; undefined until Chrome answers.
 * An Intel build of Chrome under Rosetta says no; the plans' own sections in Settings are there either way.
 */
export function useAppleSilicon(): boolean | undefined {
  const [yes, setYes] = useState<boolean>();
  useEffect(() => {
    void chrome.runtime.getPlatformInfo().then(({ os, arch }) => setYes(os === 'mac' && arch.startsWith('arm')));
  }, []);
  return yes;
}

/** The way from a plan's page to the one place where the default model and its reasoning effort are chosen. */
export function DefaultModelLink() {
  return (
    <a href="#providers" className="self-start text-sm text-nb-link underline">
      {t('plans.choose')}
    </a>
  );
}

/** Settings opens in a tab of its own; once the plan is set up there, Next works on the welcome page. */
export function PlanStartCard() {
  return (
    <SettingsCard title={t('plans.title')} description={t('plans.about')}>
      <a
        href={chrome.runtime.getURL('/options.html#chatgpt')}
        target="_blank"
        rel="noreferrer"
        className="text-nb-link underline">
        {t('plans.open')}
      </a>
    </SettingsCard>
  );
}
