// Settings → ChatGPT plan: the page all accounts share, with the sign-in of OpenAI's.
import { useRef, useState } from 'react';
import { PLAN } from '@src/llm/plan';
import { CHATGPT_PORT } from '@src/ui/chatgpt';
import type { PlanCommand, PlanReply } from '@src/ui/chatgpt';
import { Button } from '@src/ui/components';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import { PlanPage, usePlanPort } from './PlanPage';
import type { TestResults } from './PlanPage';

type Status = Extract<PlanReply, { type: 'status' }>;
const WELCOME = 'tabsprite.chatgpt.welcome';

export function ChatGPTSection() {
  const welcome = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<Status>();
  const [results, setResults] = useState<TestResults>({});
  const [problem, setProblem] = useState<MessageKey>();
  const port = usePlanPort<PlanCommand, PlanReply>(CHATGPT_PORT, { op: 'status' }, receive);
  function send(cmd: PlanCommand) {
    setProblem(undefined);
    port.send(cmd);
  }
  function receive(reply: PlanReply | null, cmd: PlanCommand) {
    if (!reply || (reply.type === 'error' && (reply.reason === 'helper' || reply.reason === 'update'))) {
      setStatus(undefined);
      setProblem(reply?.type === 'error' && reply.reason === 'update' ? 'chatgpt.update' : 'chatgpt.helper');
      return;
    }
    switch (reply.type) {
      case 'error':
        if (cmd.op === 'probe') setResults(r => ({ ...r, [cmd.model]: `chatgpt.${reply.reason}` }));
        else setProblem(`chatgpt.${reply.reason}`);
        break;
      case 'status':
        setStatus(reply);
        setResults({});
        if (!reply.status.signedIn) break;
        if (!reply.status.canInfer) return setProblem('chatgpt.grant');
        void chrome.storage.local.get(WELCOME).then(saved => {
          if (!saved[WELCOME] && welcome.current && !welcome.current.open) {
            welcome.current.showModal();
            void chrome.storage.local.set({ [WELCOME]: true });
          }
        });
        send({ op: 'models', accountRef: reply.status.accountRef });
        break;
      case 'models':
        if (!reply.models.length) setProblem('chatgpt.empty');
        break;
      case 'passed':
        if (cmd.op === 'probe') setResults(r => ({ ...r, [cmd.model]: 'plans.passed' }));
        break;
      case 'signedOut':
        setStatus({
          type: 'status',
          status: { signedIn: false },
          registered: true,
          helperVersion: status?.helperVersion,
        });
        if (!reply.confirmed) setProblem('chatgpt.unconfirmed');
        break;
    }
  }

  const { busy } = port;
  const account = status?.status.signedIn ? status.status : undefined;
  return (
    <PlanPage
      id={PLAN}
      title={t('chatgpt.title')}
      about={t('chatgpt.about')}
      note={
        <>
          {t('chatgpt.credits')}{' '}
          <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer" className="underline">
            {t('chatgpt.usage')}
          </a>
        </>
      }
      helper={status && { version: status.helperVersion }}
      signedIn={!!account?.canInfer}
      waiting={busy && busy.op !== 'probe' ? (busy.op === 'models' ? 'plans.listing' : 'chatgpt.waiting') : undefined}
      problem={problem}
      testing={busy?.op === 'probe' ? busy.model : undefined}
      results={results}
      onConnect={() => {
        setProblem(undefined);
        void port.connect().then(granted => granted || setProblem('chatgpt.permission'));
      }}
      onCancel={port.cancel}
      onRefresh={() => account && send({ op: 'models', accountRef: account.accountRef })}
      onTest={model => account && send({ op: 'probe', accountRef: account.accountRef, model })}
      account={
        <>
          <p className="text-sm">
            {account ? t('plans.signedIn', { account: account.accountLabel }) : t('plans.signedOut')}
          </p>
          <div className="flex flex-wrap gap-2">
            {!account?.canInfer && (
              <Button variant="primary" disabled={!!busy} onClick={() => send({ op: 'signIn' })}>
                {t('chatgpt.signIn')}
              </Button>
            )}
            {!account && status?.registered && (
              <Button disabled={!!busy} onClick={() => send({ op: 'signInOther' })}>
                {t('chatgpt.otherAccount')}
              </Button>
            )}
            {account && (
              <Button disabled={!!busy} onClick={() => send({ op: 'signOut', accountRef: account.accountRef })}>
                {t('chatgpt.signOut')}
              </Button>
            )}
          </div>
        </>
      }>
      <dialog
        ref={welcome}
        aria-label={t('chatgpt.title')}
        className="max-w-md rounded-xl bg-nb-bg p-6 text-nb-fg backdrop:bg-black/40">
        <h3 className="mb-2 text-lg font-semibold">{t('chatgpt.using')}</h3>
        <p>{t('chatgpt.credits')}</p>
        <Button variant="primary" className="mt-4" onClick={() => welcome.current?.close()}>
          {t('chatgpt.ok')}
        </Button>
      </dialog>
    </PlanPage>
  );
}
