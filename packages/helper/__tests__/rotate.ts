// A separate OS process sharing one vault with the other test process.
import { appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { Vault } from '../storage.ts';
import { Accounts } from '../accounts.ts';

const dir = process.argv[2];
const accounts = new Accounts(new Vault(dir), async () => {
  await appendFile(join(dir, 'calls'), '1');
  await delay(250);
  return Response.json({ access_token: 'new', refresh_token: 'replacement', expires_in: 3600, token_type: 'Bearer' });
});
if ((await accounts.access('acct', AbortSignal.timeout(5000))) !== 'new') process.exitCode = 1;
