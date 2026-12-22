// For those with a plan, or a Google account and no key: which of TabSprite's plan connections theirs works with, and
// the way there.
import { useEffect, useState } from 'react';
import { Notice } from '@src/ui/components';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { SettingsCard } from './SettingsCard';

type Plan = 'antigravity' | 'chatgpt';
const PLANS: Array<{ id: Plan; title: MessageKey; body: MessageKey }> = [
  { id: 'antigravity', title: 'plans.google', body: 'plans.googleBody' },
  { id: 'chatgpt', title: 'plans.chatgpt', body: 'plans.chatgptBody' },
];

/**
 * Whether this is a Mac with Apple silicon, the only computer the local host runs on. False until Chrome answers, and
 * for an Intel build of Chrome under Rosetta; the plans' own sections in Settings are there either way.
 */
export function useAppleSilicon(): boolean {
  const [yes, setYes] = useState(false);
  useEffect(() => {
    void chrome.runtime.getPlatformInfo().then(({ os, arch }) => setYes(os === 'mac' && arch.startsWith('arm')));
  }, []);
  return yes;
}

/** Opens the plan's section: here in Settings, in a tab of its own from the welcome page, which stays and goes on. */
function PlanLink({ plan }: { plan: Plan }) {
  const page = chrome.runtime.getURL('/options.html');
  const here = location.href.startsWith(page);
  return (
    <a
      href={here ? `#${plan}` : `${page}#${plan}`}
      {...(here ? {} : { target: '_blank', rel: 'noreferrer' })}
      className="self-start text-nb-link underline">
      {t(plan === 'chatgpt' ? 'plans.chatgptOpen' : 'plans.googleOpen')}
    </a>
  );
}

export function PlanStartCard() {
  return (
    <SettingsCard title={t('plans.title')} description={t('plans.about')} className="flex flex-col gap-5">
      <Notice tone="warn">{t('plans.mac')}</Notice>
      {PLANS.map(plan => (
        <div key={plan.id} className="flex flex-col gap-1">
          <h4 className="font-medium">{t(plan.title)}</h4>
          <p className="text-sm leading-relaxed text-nb-muted">{t(plan.body)}</p>
          <PlanLink plan={plan.id} />
        </div>
      ))}
    </SettingsCard>
  );
}

/** Under free start, for those who would rather sign in than make a key. */
export function WithoutKey() {
  if (!useAppleSilicon()) return null;
  return (
    <div className="flex flex-col gap-1 border-t border-nb-border pt-4 text-sm text-nb-muted">
      <p>
        {t('plans.noKey')} <PlanLink plan="antigravity" />
      </p>
      <p>
        {t('plans.have')} <PlanLink plan="chatgpt" />
      </p>
    </div>
  );
}
