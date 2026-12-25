// Settings → Google account: the page all accounts share, with `agy` to install and sign in to.
import { useState } from 'react';
import { AGY } from '@src/llm/antigravity';
import { ANTIGRAVITY_PORT } from '@src/ui/antigravity';
import type { AntigravityCommand, AntigravityReply } from '@src/ui/antigravity';
import { knowsProfiles } from '@src/ui/chatgpt';
import { Button } from '@src/ui/components';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { useVerified } from './google-verified';
import { PlanPage, usePlanPort } from './PlanPage';
import type { TestResults } from './PlanPage';

type Status = Extract<AntigravityReply, { type: 'status' }>;
const WAITING: Record<Exclude<AntigravityCommand['op'], 'probe'>, MessageKey> = {
  status: 'chatgpt.waiting',
  install: 'antigravity.installing',
  signIn: 'antigravity.signingIn',
  signOut: 'chatgpt.waiting',
  models: 'plans.listing',
};

export function AntigravitySection() {
  const [status, setStatus] = useState<Status>();
  const [results, setResults] = useState<TestResults>({});
  const [problem, setProblem] = useState<MessageKey>();
  const port = usePlanPort<AntigravityCommand, AntigravityReply>(ANTIGRAVITY_PORT, { op: 'status' }, receive);
  function send(cmd: AntigravityCommand) {
    setProblem(undefined);
    port.send(cmd);
  }
  function receive(reply: AntigravityReply | null, cmd: AntigravityCommand) {
    if (!reply) return setProblem('antigravity.failed');
    switch (reply.type) {
      case 'error': {
        const { reason } = reply;
        if (reason === 'helper') setStatus(undefined);
        const text: MessageKey =
          reason === 'helper' || reason === 'reload' ? `chatgpt.${reason}` : `antigravity.${reason}`;
        if (cmd.op === 'probe' && reason !== 'helper') setResults(r => ({ ...r, [cmd.model]: text }));
        else setProblem(text);
        break;
      }
      case 'status':
        setStatus(reply);
        setResults({});
        if (reply.status.installed && reply.status.signedIn) send({ op: 'models' });
        break;
      case 'models':
        if (!reply.count) setProblem('antigravity.noModels');
        break;
      case 'passed':
        if (cmd.op === 'probe') setResults(r => ({ ...r, [cmd.model]: 'plans.passed' }));
        break;
    }
  }

  const { busy } = port;
  useVerified(problem === 'antigravity.verify' && !busy, () => send({ op: 'signIn' }));
  const agy = status?.status;
  const signedIn = !!agy?.installed && agy.signedIn;
  return (
    <PlanPage
      id={AGY}
      title={t('antigravity.title')}
      about={t('antigravity.about')}
      note={
        <>
          <p>{t('antigravity.data')}</p>
          <p className="mt-2">
            {t('antigravity.terms')}{' '}
            <a href="https://antigravity.google/terms" target="_blank" rel="noreferrer" className="underline">
              {t('antigravity.termsLink')}
            </a>
          </p>
        </>
      }
      helper={status && { version: status.helperVersion }}
      signedIn={signedIn}
      waiting={busy && busy.op !== 'probe' ? WAITING[busy.op] : undefined}
      problem={problem}
      testing={busy?.op === 'probe' ? busy.model : undefined}
      results={results}
      onConnect={() => {
        setProblem(undefined);
        void port.connect().then(granted => granted || setProblem('chatgpt.permission'));
      }}
      onCancel={port.cancel}
      onRefresh={() => send({ op: 'models' })}
      onTest={model => send({ op: 'probe', model })}
      account={
        agy?.installed ? (
          <>
            <p className="text-sm">
              {agy.signedIn
                ? t('plans.signedIn', { account: `${agy.account ? `${agy.account} · ` : ''}agy ${agy.version}` })
                : t('plans.signedOut')}
            </p>
            {agy.signedIn && knowsProfiles(status?.helperVersion) && (
              <Button className="self-start" disabled={!!busy} onClick={() => send({ op: 'signOut' })}>
                {t('chatgpt.signOut')}
              </Button>
            )}
            {!agy.signedIn && (
              <>
                <Button
                  variant="primary"
                  className="self-start"
                  disabled={!!busy}
                  onClick={() => send({ op: 'signIn' })}>
                  {t('antigravity.signIn')}
                </Button>
                <p className="text-sm text-nb-muted">{t('antigravity.signInHint')}</p>
              </>
            )}
          </>
        ) : (
          <>
            <p className="text-sm">{t('antigravity.missing')}</p>
            <Button variant="primary" className="self-start" disabled={!!busy} onClick={() => send({ op: 'install' })}>
              {t('antigravity.install')}
            </Button>
            <p className="text-sm text-nb-muted">{t('antigravity.installHint')}</p>
          </>
        )
      }
    />
  );
}
