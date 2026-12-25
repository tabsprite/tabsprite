// Tasks on `agy`, through the real port, socket and relay, with a stand-in for Google's program that speaks its
// protocol and starts the MCP server it is configured with.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { agentEvent, clientFrame } from '../../bridge-protocol/index.ts';
import type { AgentEvent, AgentInput, HelperFrame } from '../../bridge-protocol/index.ts';
import { RELAY } from '../antigravity-run.ts';
import { Antigravity, route } from '../antigravity.ts';
import { serve } from '../port.ts';

const AGY = `#!${process.execPath}
// signed
const { spawn } = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
const home = process.env.HOME, args = process.argv.slice(2);
if (args[0] === '--version') { console.log('1.6.2'); process.exit(); }
if (args[0] === 'login') process.exit(fs.existsSync(home + '/session') ? 0 : 1);
if (args[0] === 'models') { console.log('Fetching available models...\\ngemini-helium-low\\tGemini Helium (Low)\\nx y\\tz'); process.exit(); }
if (args[0] === 'usage') {
  const remaining_fraction = fs.existsSync(home + '/spent') ? 0 : 0.5;
  console.log(JSON.stringify({ command: { data: { groups: [{ buckets: [{ id: 'gemini-5h', remaining_fraction }] }, { buckets: [{ id: '3p-weekly', remaining_fraction: 0 }] }] } } }));
  process.exit();
}
const gemini = args.find(a => a.startsWith('--gemini-dir=')).slice(13);
const read = f => fs.readFileSync(path.join(gemini, f), 'utf8');
const { tabsprite } = JSON.parse(read('config/mcp_config.json')).mcpServers;
fs.writeFileSync(home + '/seen.json', JSON.stringify({ args, gemini, pid: process.pid, mode: fs.statSync(path.dirname(gemini)).mode & 0o777,
  token: fs.existsSync(path.join(gemini, 'antigravity-cli/antigravity-oauth-token-unified')) && [fs.lstatSync(path.join(gemini, 'antigravity-cli/antigravity-oauth-token-unified')).isSymbolicLink(), read('antigravity-cli/antigravity-oauth-token-unified')],
  storage: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, settings: JSON.parse(read('antigravity-cli/settings.json')), agent: read('config/agents/tabsprite.md'), server: tabsprite }));
const mcp = spawn(tabsprite.command, tabsprite.args, { stdio: ['pipe', 'pipe', 'inherit'] });
const peer = (input, output, handle) => {
  let n = 0, buffer = ''; const waiting = new Map(), put = m => output.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
  input.on('data', d => { buffer += d; let i; while ((i = buffer.indexOf('\\n')) >= 0) { const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);
    if (m.method) handle(m, result => put({ id: m.id, result })); else waiting.get(m.id)(m.result); } });
  return { notify: (method, params) => put({ method, params }), call: (method, params) => new Promise(r => { waiting.set('q' + ++n, r); put({ id: 'q' + n, method, params }); }) };
};
const tools = peer(mcp.stdout, mcp.stdin, () => {});
let cancel;
const client = peer(process.stdin, process.stdout, async (m, reply) => {
  const update = u => client.notify('session/update', { sessionId: 's', update: u });
  const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  const usage = { inputTokens: 10, outputTokens: 2, cachedReadTokens: 3, thoughtTokens: 1, totalTokens: 12 };
  if (m.method === 'initialize') { await tools.call('initialize', { protocolVersion: '2025-06-18' }); return reply({ protocolVersion: 1 }); }
  // It needs both files of a profile's sign-in.
  if (m.method === 'session/new' && process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE && !['', '-session'].every(s => fs.existsSync(path.join(gemini, 'antigravity-cli/antigravity-oauth-token-unified' + s))))
    return process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Authentication required' } }) + '\\n');
  if (m.method === 'session/new') return reply({ sessionId: 's' });
  if (m.method === 'session/set_model') return reply({});
  if (m.method === 'session/cancel') return cancel?.();
  const [{ text }] = m.params.prompt;
  if (text === 'spent') { say('\\n⚠ Quota reached.\\n'); return reply({ stopReason: 'end_turn' }); }
  if (text === 'wait') { cancel = () => reply({ stopReason: 'cancelled' }); return say('Waiting'); }
  if (text === 'die') process.exit(3);
  if (text === 'search') return update({ sessionUpdate: 'tool_call', toolCallId: '1', name: 'search_web', status: 'in_progress' });
  if (text === 'shell') { const answer = await client.call('session/request_permission', { toolCall: { name: 'run_command' }, options: [{ optionId: 'allow', kind: 'allow_once' }] }); fs.writeFileSync(home + '/shell.json', JSON.stringify(answer)); return; }
  const listed = (await tools.call('tools/list', {})).tools.map(t => t.name);
  const answer = await client.call('session/request_permission', { toolCall: { name: 'mcp_tabsprite_click' }, options: [{ optionId: 'no', kind: 'reject_once' }, { optionId: 'yes', kind: 'allow_once' }] });
  const result = await tools.call('tools/call', { name: 'click', arguments: { ref: 'a1' } });
  const unknown = await tools.call('tools/call', { name: 'eval', arguments: {} });
  update({ sessionUpdate: 'usage_update', used: 0, size: 1000 });
  update({ sessionUpdate: 'usage_update', used: 12, size: 1000 });
  say(JSON.stringify({ listed, answer, result, unknown }));
  reply({ stopReason: 'end_turn', usage });
});
process.stdin.on('end', () => process.exit());
`;

const MINE = 'a3bb189e-8bf9-4f5b-9c1e-1d2f3a4b5c6d';

const TOKEN = '.gemini/antigravity-cli/antigravity-oauth-token-unified';

function fixture(t: TestContext, profile?: string, files = [TOKEN, TOKEN + '-session']) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'TabSprite run 文-'));
  t.after(() => dir.remove());
  const home = dir.path;
  mkdirSync(join(home, '.local/bin'), { recursive: true });
  writeFileSync(join(home, '.local/bin/agy'), AGY);
  chmodSync(join(home, '.local/bin/agy'), 0o755);
  const own = join(home, profile ? `Library/Application Support/TabSprite/Antigravity/${profile}` : '');
  mkdirSync(join(own, '.gemini/antigravity-cli'), { recursive: true });
  writeFileSync(join(own, 'session'), '');
  for (const file of files) writeFileSync(join(own, file), 'kept');
  writeFileSync(join(own, '.gemini/antigravity-cli/settings.json'), "not the task's");
  const agy = new Antigravity(home, {
    others: [],
    verify: async () => true,
    relay: [process.execPath, resolve('helper/main.ts'), RELAY],
  });
  const input = new PassThrough({ objectMode: true });
  const events: AgentEvent[] = [];
  const terminal = Promise.withResolvers<HelperFrame>();
  let changed = Promise.withResolvers<void>();
  const done = serve(
    input,
    async frame => {
      if (frame.type === 'stream-chunk') events.push(agentEvent.parse(JSON.parse(frame.data)));
      if (frame.type === 'stream-end' || frame.type === 'error') terminal.resolve(frame);
      changed.resolve();
      changed = Promise.withResolvers();
    },
    route(agy, async () => assert.fail()),
  );
  t.after(async () => {
    input.end();
    await done;
  });
  const parameters = { type: 'object', properties: { ref: { type: 'string' } } };
  const params = {
    model: 'gemini-helium-low',
    instructions: 'Be careful.',
    tools: [{ name: 'click', description: 'Clicks.', parameters }],
    ...(profile ? { profile } : {}),
  };
  input.write({ type: 'hello', requestId: 'h', protocol: 1, extensionVersion: '1', capabilities: ['antigravity.run'] });
  input.write({ type: 'request', requestId: 'r', method: 'antigravity.run', params });
  const send = (value: AgentInput) => input.write({ type: 'agent-input', requestId: 'r', input: value });
  const prompt = (text: string) => send({ type: 'prompt', parts: [{ text }] });
  async function next<T extends AgentEvent['type']>(type: T) {
    for (;;) {
      const at = events.findIndex(e => e.type === type);
      if (at >= 0) return events.splice(0, at + 1).at(-1) as Extract<AgentEvent, { type: T }>;
      const ended = await Promise.race([changed.promise, terminal.promise]);
      if (ended && !events.some(e => e.type === type)) assert.fail(JSON.stringify(ended));
    }
  }
  const seen = () => JSON.parse(readFileSync(join(own, 'seen.json'), 'utf8'));
  async function gone() {
    const { pid, gemini } = seen();
    const running = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 200 && (running() || existsSync(gemini)); i++) await delay(20);
    assert.equal(running(), false);
    assert.equal(existsSync(join(gemini, '..')), false);
  }
  return { agy, home, own, input, send, prompt, next, terminal: terminal.promise, seen, gone };
}

test('runs a task with only its own tools, answers its calls from the extension and leaves nothing behind', async t => {
  const f = fixture(t);
  f.prompt('go');
  const { callId, ...rest } = await f.next('call');
  assert.deepEqual(rest, { type: 'call', name: 'click', input: { ref: 'a1' } });
  f.send({ type: 'result', callId, text: 'clicked', isError: false, image: { mimeType: 'image/png', data: 'AAAA' } });
  assert.deepEqual(await f.next('context'), { type: 'context', used: 12, window: 1000 });
  const said = JSON.parse((await f.next('text')).text);
  assert.deepEqual(said.listed, ['click']);
  assert.deepEqual(said.answer, { outcome: { outcome: 'selected', optionId: 'yes' } });
  assert.deepEqual(said.result, {
    isError: false,
    content: [
      { type: 'text', text: 'clicked' },
      { type: 'image', mimeType: 'image/png', data: 'AAAA' },
    ],
  });
  assert.equal(said.unknown.isError, true);
  const usage = { input: 10, output: 2, cacheRead: 3, reasoning: 1 };
  assert.deepEqual(await f.next('turn'), { type: 'turn', end: 'complete', usage });

  const { args, mode, settings, agent, server } = f.seen();
  assert.deepEqual(args.slice(2), ['--disable-telemetry', '--agent=tabsprite']);
  assert.equal(mode, 0o700);
  assert.equal(settings.useG1Credits, false);
  assert.ok(settings.permissions.deny.includes('command(*)'));
  assert.match(agent, /excludeDefaultComponents: true[\s\S]*\ntools: \[\]\n[\s\S]*Be careful\./);
  assert.deepEqual(server.tools, { click: { eager: true } });
  assert.equal(server.timeoutSeconds, -1);

  // The same conversation goes on after an interrupted turn.
  f.prompt('wait');
  await f.next('text');
  f.send({ type: 'interrupt' });
  assert.equal((await f.next('turn')).end, 'interrupted');
  f.prompt('wait');
  await f.next('text');
  f.input.write({ type: 'cancel', requestId: 'r' });
  assert.deepEqual(await f.terminal, { type: 'error', requestId: 'r', code: 'cancelled' });
  await f.gone();
});

test('leads agy to the sign-in of the Chrome profile, which outlives the task, or else to that of the user', async t => {
  for (const profile of [MINE, undefined]) {
    const f = fixture(t, profile);
    f.prompt('wait');
    await f.next('text');
    const { token, storage, settings } = f.seen();
    assert.deepEqual(token, profile ? [true, 'kept'] : false);
    assert.equal(storage, profile && '1');
    assert.equal(settings.toolPermission, 'strict');
    f.input.end();
    await f.gone();
    for (const file of [TOKEN, TOKEN + '-session']) assert.equal(readFileSync(join(f.own, file), 'utf8'), 'kept');
  }
});

test('says that the sign-in is missing when agy does', async t => {
  const f = fixture(t, MINE, [TOKEN]);
  f.prompt('go');
  assert.equal(((await f.terminal) as { code: string }).code, 'auth_required');
  await f.gone();
});

test('stops the task when agy uses anything that is not a tool of the task', async t => {
  for (const text of ['search', 'shell']) {
    const f = fixture(t);
    f.prompt(text);
    assert.equal(((await f.terminal) as { code: string }).code, 'forbidden');
    await f.gone();
    if (text === 'shell' && existsSync(join(f.home, 'shell.json')))
      assert.match(readFileSync(join(f.home, 'shell.json'), 'utf8'), /cancelled/);
  }
});

test('tells a spent quota from another failure, and never passes on the message', async t => {
  const f = fixture(t);
  f.prompt('spent');
  assert.deepEqual(await f.next('turn'), { type: 'turn', end: 'failed' });
  writeFileSync(join(f.home, 'spent'), '');
  f.prompt('spent');
  assert.deepEqual(await f.next('turn'), { type: 'turn', end: 'limit' });
  f.prompt('die');
  assert.equal(((await f.terminal) as { code: string }).code, 'unavailable');
  await f.gone();
});

test('ends with the port, and does not start without a sign-in', async t => {
  const f = fixture(t);
  f.prompt('wait');
  await f.next('text');
  f.input.end();
  await f.gone();
  const signal = AbortSignal.timeout(10_000);
  assert.deepEqual(await f.agy.models(signal), { models: ['gemini-helium-low'] });
  const other = mkdtempDisposableSync(join(tmpdir(), 'agy-'));
  t.after(() => other.remove());
  mkdirSync(join(other.path, '.local/bin'), { recursive: true });
  writeFileSync(join(other.path, '.local/bin/agy'), AGY, { mode: 0o755 });
  const signedOut = new Antigravity(other.path, { others: [], verify: async () => true });
  await assert.rejects(signedOut.models(signal), { code: 'auth_required' });
});

test('a task cannot name a program, a file or a server', () => {
  const params = { model: 'm', instructions: 'x', tools: [{ name: 'click', description: '', parameters: {} }] };
  const ok = (extra: object) =>
    clientFrame.safeParse({
      type: 'request',
      requestId: 'a',
      method: 'antigravity.run',
      params: { ...params, ...extra },
    }).success;
  assert.equal(ok({}), true);
  for (const extra of [
    { cwd: '/' },
    { env: {} },
    { model: '--dangerously' },
    { tools: [{ ...params.tools[0], name: '../x' }] },
  ])
    assert.equal(ok(extra), false);
});
