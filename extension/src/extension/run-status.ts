// Stores a run's status. While the run goes on, the loop, the queue and the open card write to the stored record too,
// so only the status changes there; the RunManager's own copy does not have what they wrote.
import { getRun, putRun } from '@src/store/conversations';
import type { RunRecord } from '@src/store/types';

export async function putStatus(record: RunRecord): Promise<void> {
  const { conversationId, runId, status, reason } = record;
  const stored = await getRun(conversationId);
  if (stored?.runId !== runId || (status !== 'running' && status !== 'awaiting_user')) return putRun(record);
  // A run that works waits on no card.
  const pendingPrompt = status === 'awaiting_user' ? stored.pendingPrompt : undefined;
  await putRun({ ...stored, status, reason, pendingPrompt });
}
