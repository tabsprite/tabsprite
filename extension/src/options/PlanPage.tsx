// The page of an account whose models run tasks through the helper, the same for ChatGPT and Google: the helper, the
// account, then its models, each step open once the one before it is done.
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { planRoles } from '@src/llm/plan';
import { providersStorage } from '@src/store/settings';
import type { ProviderConfig } from '@src/store/settings';
import { HELPER_PACKAGE, knowsProfiles } from '@src/ui/chatgpt';
import { Button, Notice } from '@src/ui/components';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { CheckIcon } from '@src/ui/icons';
import { STORE_ID } from '../../../packages/bridge-protocol/store';
import { DefaultModelLink } from './PlanStart';
import { SettingsCard } from './SettingsCard';

/**
 * One command at a time to the worker, over a port of its own; closing it cancels the command. `receive` gets the reply,
 * or null when the port was lost. `first` is sent on opening the page once Chrome may reach the helper.
 */
export function usePlanPort<C extends object, R extends object>(
  name: string,
  first: C,
  receive: (reply: R | null, cmd: C) => void,
) {
  const active = useRef<chrome.runtime.Port | null>(null);
  const [busy, setBusy] = useState<C>();
  function cancel() {
    active.current?.disconnect();
    active.current = null;
    setBusy(undefined);
  }
  function send(cmd: C) {
    cancel();
    setBusy(cmd);
    const port = chrome.runtime.connect({ name });
    active.current = port;
    const finish = (reply: R | null) => {
      if (active.current !== port) return;
      cancel();
      receive(reply, cmd);
    };
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      finish(null);
    });
    port.onMessage.addListener(finish);
    port.postMessage(cmd);
  }
  /** False when the user does not let Chrome reach the helper. */
  async function connect(): Promise<boolean> {
    const granted = await chrome.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false);
    if (granted) send(first);
    return granted;
  }
  useEffect(() => {
    let open = true;
    void chrome.permissions.contains({ permissions: ['nativeMessaging'] }).then(granted => {
      if (open && granted && !active.current) send(first);
    });
    return () => {
      open = false;
      active.current?.disconnect();
      active.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on opening
  }, []);
  return { busy, send, cancel, connect };
}

function Step({ title, done, children }: { title: string; done: boolean; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-nb-border pt-4">
      <h4 className="flex items-center gap-1.5 font-medium">
        {title}
        {done ? <CheckIcon size={16} className="text-emerald-700 dark:text-emerald-300" /> : null}
      </h4>
      {children}
    </section>
  );
}

function HelperInstall({ open }: { open: boolean }) {
  return (
    <details open={open} className="rounded-lg border border-nb-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">{t('chatgpt.install')}</summary>
      <p className="my-3 text-nb-muted">{t('chatgpt.steps')}</p>
      <a href={HELPER_PACKAGE} className="text-nb-link underline">
        {t('chatgpt.download')}
      </a>
      {chrome.runtime.id !== STORE_ID && (
        <>
          <p className="mt-3 text-nb-muted">{t('chatgpt.unpacked')}</p>
          <code className="mt-2 block select-all break-all">
            {`"$HOME/Library/Application Support/TabSprite/Helper/tabsprite-helper" --install ${chrome.runtime.id}`}
          </code>
        </>
      )}
    </details>
  );
}

const NONE: ProviderConfig[] = [];

/** What a test of a model said: that it passed, or why not. */
export type TestResults = Record<string, MessageKey>;

export function PlanPage({
  id,
  title,
  about,
  note,
  helper,
  account,
  signedIn,
  waiting,
  problem,
  testing,
  results,
  onConnect,
  onCancel,
  onRefresh,
  onTest,
  children,
}: {
  /** The provider whose models the page lists. */
  id: string;
  title: string;
  about: string;
  note: ReactNode;
  /** The helper answered, with its version when it says one. */
  helper?: { version?: string };
  /** Who is signed in, in words, and the buttons and hints of the account step. */
  account: ReactNode;
  /** Signed in, and allowed to run tasks. */
  signedIn: boolean;
  /** What is under way, unless it is a test. */
  waiting?: MessageKey;
  problem?: MessageKey;
  testing?: string;
  results: TestResults;
  onConnect: () => void;
  onCancel: () => void;
  onRefresh: () => void;
  onTest: (model: string) => void;
  children?: ReactNode;
}) {
  const models = useStorage(providersStorage, NONE).find(p => p.id === id)?.models ?? [];
  const roles = planRoles(models.map(m => m.name));
  const busy = !!waiting || !!testing;
  // The store updates the extension by itself, and the helper only when the user installs it.
  const old = !!helper && !knowsProfiles(helper.version);
  // Under the step it is about: the first one that is not done.
  const status = (
    <div role="status" className="flex flex-col items-start gap-2 text-sm empty:hidden">
      {waiting ? (
        <>
          <span>{t(waiting)}</span>
          <Button onClick={onCancel}>{t('common.cancel')}</Button>
        </>
      ) : problem ? (
        <>
          <Notice tone="warn">{t(problem)}</Notice>
          {problem === 'chatgpt.reload' && (
            <Button onClick={() => chrome.runtime.reload()}>{t('chatgpt.reloadNow')}</Button>
          )}
        </>
      ) : null}
    </div>
  );
  return (
    <SettingsCard title={title} description={about} className="flex flex-col gap-5">
      {children}
      <Notice>{note}</Notice>
      <Step title={t('plans.helper')} done={!!helper}>
        <p className="text-sm text-nb-muted">{t('plans.helperHint')}</p>
        {helper && (
          <p className="text-sm">
            {helper.version ? t('chatgpt.connected', { version: helper.version }) : t('google.connected')}
          </p>
        )}
        <Button className="self-start" variant={helper ? undefined : 'primary'} disabled={busy} onClick={onConnect}>
          {t(helper ? 'chatgpt.refresh' : 'chatgpt.connect')}
        </Button>
        {!helper && status}
        {old && <Notice tone="warn">{t('chatgpt.old')}</Notice>}
        <HelperInstall open={old || (!helper && !busy)} />
      </Step>
      {helper && (
        <Step title={t('plans.account')} done={signedIn}>
          {account}
          {!signedIn && status}
        </Step>
      )}
      {helper && signedIn && (
        <Step title={t('plans.models')} done={models.length > 0}>
          {models.length > 0 && (
            <>
              <p className="text-sm text-nb-muted">{t('plans.ready')}</p>
              <DefaultModelLink />
              <ul className="divide-y divide-nb-border border-y border-nb-border text-sm">
                {models.map(({ name }) => {
                  const role = roles.get(name);
                  const result = results[name];
                  return (
                    <li key={name} className="flex flex-col gap-2 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 break-words">
                          {name}
                          {role && <span className="text-nb-muted"> · {t(`chatgpt.role.${role}`)}</span>}
                        </span>
                        <span role="status">
                          {testing === name ? (
                            t('plans.testing')
                          ) : result === 'plans.passed' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                              <CheckIcon size={14} />
                              {t(result)}
                            </span>
                          ) : null}
                        </span>
                        {testing === name ? (
                          <Button onClick={onCancel}>{t('common.cancel')}</Button>
                        ) : (
                          <Button
                            aria-label={`${t('plans.test')}: ${name}`}
                            disabled={busy}
                            onClick={() => onTest(name)}>
                            {t('plans.test')}
                          </Button>
                        )}
                      </div>
                      {result && result !== 'plans.passed' && testing !== name && (
                        <div role="status">
                          <Notice tone="warn">{t(result)}</Notice>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="text-sm text-nb-muted">{t('plans.testHint')}</p>
            </>
          )}
          <Button className="self-start" disabled={busy} onClick={onRefresh}>
            {t('plans.refresh')}
          </Button>
          {status}
        </Step>
      )}
    </SettingsCard>
  );
}
