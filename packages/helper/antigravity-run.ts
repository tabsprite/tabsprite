// Runs a task on Google's `agy`, with its own agent loop, through its Agent Client Protocol. It gets one set of tools:
// those of the task, over an MCP server that lives in this process. A call goes to the extension, where TabSprite's
// approvals and site rules apply as to any other task, and the result goes back.
//
// `agy` is a coding agent, so what it could do by itself is taken away in layers: an agent definition with no built-in
// tools, rules that deny them, and a check here that stops the task when it uses anything else. Everything it stores is
// in a folder of the task's own, which only this user can read and which is deleted at the end.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import { BridgeError } from '../bridge-protocol/index.ts';
import type { AgentEvent, AgentInput, AgentTask } from '../bridge-protocol/index.ts';
import metadata from '../package.json' with { type: 'json' };
import { log, word } from './log.ts';
import type { Inputs, Send } from './port.ts';

/** This program's argument when `agy` starts it as the MCP server of a task. */
export const RELAY = '--antigravity-tools';
const SERVER = 'tabsprite';
const FOLDER = 'tabsprite-agy-';
/** What `agy` keeps with every built-in tool removed. They reach only this server's resources, and it has none. */
const HARMLESS = new Set(['list_resources', 'read_resource', 'manage_task']);
const START = 60_000;
const DENIED = ['command', 'read_file', 'write_file', 'read_url', 'execute_url', 'download_url', 'unsandboxed'];

/** Joins the standard streams `agy` gives its MCP server to the socket of the task. */
export async function relay(path: string) {
  const socket = connect(path);
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
  await once(socket, 'close');
  process.stdin.destroy();
}

interface Options {
  binary: string;
  env: NodeJS.ProcessEnv;
  /** Where a Chrome profile's own sign-in is kept; without it `agy` finds the user's in the keychain. */
  signIn?: string;
  relay: string[];
  task: AgentTask;
  signal: AbortSignal;
  send: Send;
  inputs: Inputs;
  /** Whether the account's quota is used up. */
  exhausted: () => Promise<boolean>;
}

/** Folders left by a helper that was killed. The name has the process id. */
async function sweep() {
  for (const name of await readdir(tmpdir()).catch(() => [])) {
    const pid = Number(new RegExp(`^${FOLDER}(\\d+)-`).exec(name)?.[1]);
    if (!pid) continue;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH')
        await rm(join(tmpdir(), name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * During a task `agy` looks for its sign-in in the task's folder. Links lead it to the profile's: TabSprite neither
 * reads nor copies it, and deleting the folder removes only the links.
 */
async function link(signIn: string, folder: string) {
  for (const name of await readdir(signIn).catch(() => []))
    if (/^antigravity-oauth-token(-[a-z]+)*$/.test(name)) await symlink(join(signIn, name), join(folder, name));
}

async function prepare(folder: string, socket: string, command: string[], task: AgentTask) {
  const gemini = join(folder, 'gemini');
  await mkdir(join(folder, 'work'));
  await mkdir(join(gemini, 'antigravity-cli'), { recursive: true });
  await mkdir(join(gemini, 'config/agents'), { recursive: true });
  const settings = {
    toolPermission: 'strict',
    agentMode: 'default',
    // Never spend the user's paid credits once the plan's quota is used up.
    useG1Credits: false,
    allowNonWorkspaceAccess: false,
    permissions: { deny: DENIED.map(action => action + '(*)'), ask: ['mcp(*)'], allow: [] },
  };
  const server = {
    command: command[0],
    args: [...command.slice(1), socket],
    // A call can wait for the user's answer, for as long as they take.
    timeoutSeconds: -1,
    // Shown to the model with their parameters. Otherwise it sees only names, and guesses.
    tools: Object.fromEntries(task.tools.map(t => [t.name, { eager: true }])),
  };
  const agent = `---
name: tabsprite
description: Works in the user's browser through TabSprite.
excludeDefaultComponents: true
mainAgent: true
subagent: false
tools: []
---

Your tools come from the MCP server ${SERVER}, and have its name before their own: where these instructions say
\`snapshot\`, call \`mcp_${SERVER}_snapshot\`. You have no files, shell or web search.

${task.instructions}
`;
  await Promise.all([
    writeFile(join(gemini, 'antigravity-cli/settings.json'), JSON.stringify(settings)),
    writeFile(join(gemini, 'config/mcp_config.json'), JSON.stringify({ mcpServers: { [SERVER]: server } })),
    writeFile(join(gemini, 'config/agents/tabsprite.md'), agent),
  ]);
  return gemini;
}

/** The protocol's error for a session that needs a sign-in first. */
const SIGNED_OUT = -32000;
type Id = string | number;
interface Message {
  id?: Id;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: unknown };
}

/** JSON-RPC, one message a line, in both directions. */
class Rpc {
  readonly #output: Writable;
  #next = 0;
  readonly #waiting = new Map<Id, PromiseWithResolvers<unknown>>();
  constructor(
    input: Readable,
    output: Writable,
    handle: (method: string, params: Record<string, unknown>, id?: Id) => unknown,
    fail: (error: unknown) => void,
  ) {
    this.#output = output;
    // A closed pipe is seen when the process or the connection ends.
    output.on('error', () => undefined);
    createInterface({ input }).on('line', line => {
      try {
        const m = JSON.parse(line) as Message;
        if (m.method !== undefined) {
          void Promise.resolve(handle(m.method, m.params ?? {}, m.id)).then(result => {
            if (m.id === undefined) return;
            this.#write(
              result === undefined ? { id: m.id, error: { code: -32601, message: 'No' } } : { id: m.id, result },
            );
          }, fail);
          return;
        }
        const waiting = this.#waiting.get(m.id!);
        this.#waiting.delete(m.id!);
        if (m.error) waiting?.reject(new BridgeError(m.error.code === SIGNED_OUT ? 'auth_required' : 'upstream_error'));
        else waiting?.resolve(m.result);
      } catch (error) {
        fail(error);
      }
    });
  }
  #write(message: object) {
    this.#output.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }
  notify(method: string, params: object) {
    this.#write({ method, params });
  }
  call(method: string, params: object) {
    const id = ++this.#next;
    const waiting = Promise.withResolvers<unknown>();
    this.#waiting.set(id, waiting);
    this.#write({ id, method, params });
    return waiting.promise;
  }
}

const session = z.object({ sessionId: z.string() });
const tokens = z.number().int().nonnegative().catch(0);
const stopped = z.object({
  stopReason: z.string(),
  usage: z
    .object({ inputTokens: tokens, outputTokens: tokens, cachedReadTokens: tokens, thoughtTokens: tokens })
    .optional()
    .catch(undefined),
});
const update = z.object({
  sessionUpdate: z.string(),
  content: z.unknown().optional(),
  name: z.string().optional(),
  status: z.string().optional(),
});
const size = z.object({ used: z.int().positive(), size: z.int().positive() });
const textContent = z.object({ text: z.string() });
const permission = z.object({
  toolCall: z.object({ name: z.string() }),
  options: z.array(z.object({ optionId: z.string(), kind: z.string() })),
});
const call = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) });
/** `agy` reports its own failures as a message that starts like this, in a turn that ends normally. */
const PROBLEM = /^\n⚠ /;

const ENDS: Record<string, Extract<AgentEvent, { type: 'turn' }>['end']> = {
  end_turn: 'complete',
  cancelled: 'interrupted',
  max_tokens: 'cut',
  max_turn_requests: 'cut',
  refusal: 'refused',
};

function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'exit');
  const kill = (signal: NodeJS.Signals) => {
    try {
      // Its group: `agy` starts the relay.
      process.kill(-child.pid!, signal);
    } catch {
      // Already gone.
    }
  };
  kill('SIGTERM');
  const timer = setTimeout(kill, 1000, 'SIGKILL');
  return ended.finally(() => clearTimeout(timer));
}

/** Runs until the client ends the task, by cancelling it or closing the port. Rejects when `agy` cannot go on. */
export async function runTask(options: Options): Promise<void> {
  const { binary, env, signIn, relay, task, signal, send, inputs, exhausted } = options;
  const over = Promise.withResolvers<never>();
  over.promise.catch(() => undefined);
  const fail = (error: unknown) => over.reject(error);
  signal.throwIfAborted();
  const abort = () => fail(new BridgeError('cancelled'));
  signal.addEventListener('abort', abort);

  let sending = Promise.resolve();
  const emit = (event: AgentEvent) => {
    sending = sending.then(() => send('agent', JSON.stringify(event) + '\n'));
    sending.catch(fail);
  };

  await sweep();
  // Short, since a socket's path has at most 103 bytes on macOS. `mkdtemp` makes it readable by its owner only.
  const folder = await mkdtemp(join(tmpdir(), `${FOLDER}${process.pid}-`));
  const connections = new Set<Socket>();
  const names = new Set(task.tools.map(t => t.name));
  const results = new Map<string, PromiseWithResolvers<Extract<AgentInput, { type: 'result' }>>>();
  let child: ChildProcess | undefined;

  const serveTools = async (method: string, params: Record<string, unknown>) => {
    if (method === 'initialize')
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER, version: metadata.version },
      };
    if (method === 'ping') return {};
    if (method === 'tools/list')
      return {
        tools: task.tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.parameters })),
      };
    if (method !== 'tools/call') return undefined;
    const { name, arguments: input } = call.parse(params);
    if (!names.has(name))
      return { isError: true, content: [{ type: 'text', text: `error: ${name} is not available.` }] };
    const callId = randomUUID();
    const waiting = Promise.withResolvers<Extract<AgentInput, { type: 'result' }>>();
    results.set(callId, waiting);
    emit({ type: 'call', callId, name, input });
    const { text, isError, image } = await waiting.promise;
    return {
      isError,
      content: [{ type: 'text', text }, ...(image ? [{ type: 'image', ...image }] : [])],
    };
  };
  const server = createServer(socket => {
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
    socket.on('error', () => undefined);
    new Rpc(socket, socket, serveTools, fail);
  });

  try {
    const path = join(folder, 's');
    server.on('error', fail);
    server.listen(path);
    await Promise.race([once(server, 'listening'), over.promise]);
    const gemini = await prepare(folder, path, relay, task);
    if (signIn) await link(signIn, join(gemini, 'antigravity-cli'));
    signal.throwIfAborted();
    child = spawn(binary, ['acp', '--gemini-dir=' + gemini, '--disable-telemetry', '--agent=tabsprite'], {
      cwd: join(folder, 'work'),
      env,
      detached: true,
      // Its messages can hold page text or account details: neither kept nor logged.
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    child.on('error', fail);
    child.on('exit', () => fail(new BridgeError('unavailable')));

    let problem = false;
    let thought = 0;
    const allowed = (name: string) =>
      name.startsWith(`mcp_${SERVER}_`) && names.has(name.slice(`mcp_${SERVER}_`.length));
    const refuse = (name: string) => {
      log('antigravity_tool_refused', { tool: word(name) });
      fail(new BridgeError('forbidden'));
    };
    const handle = (method: string, params: Record<string, unknown>) => {
      if (method === 'session/request_permission') {
        const { toolCall, options } = permission.parse(params);
        // Allowed here only to reach TabSprite, which decides about the action itself.
        const option = allowed(toolCall.name) && options.find(o => o.kind === 'allow_once');
        if (!option) {
          refuse(toolCall.name);
          return { outcome: { outcome: 'cancelled' } };
        }
        return { outcome: { outcome: 'selected', optionId: option.optionId } };
      }
      if (method !== 'session/update') return undefined;
      const u = update.parse(params.update);
      if (u.sessionUpdate === 'usage_update') {
        const { data } = size.safeParse(params.update);
        if (data) emit({ type: 'context', used: data.used, window: data.size });
        return;
      }
      if (u.sessionUpdate === 'agent_message_chunk') {
        const text = textContent.safeParse(u.content).data?.text;
        if (!text) return;
        problem = PROBLEM.test(text);
        if (!problem) emit({ type: 'text', text });
      } else if (u.sessionUpdate === 'agent_thought_chunk' && Date.now() - thought > 10_000) {
        thought = Date.now();
        emit({ type: 'thinking' });
      } else if (
        (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') &&
        u.name !== undefined &&
        u.status !== 'failed' &&
        !allowed(u.name) &&
        !HARMLESS.has(u.name)
      )
        // One that asked for no permission, as a later version of `agy` could have.
        refuse(u.name);
    };
    const rpc = new Rpc(child.stdout!, child.stdin!, handle, fail);

    const open = async () => {
      await rpc.call('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'tabsprite', version: metadata.version },
      });
      const started = await rpc.call('session/new', { cwd: join(folder, 'work'), mcpServers: [] });
      const { sessionId } = session.parse(started);
      await rpc.call('session/set_model', { sessionId, modelId: task.model });
      return sessionId;
    };
    const late = setTimeout(fail, START, new BridgeError('timeout'));
    const sessionId = await Promise.race([open(), over.promise]).finally(() => clearTimeout(late));

    const prompt = async (parts: Extract<AgentInput, { type: 'prompt' }>['parts']) => {
      problem = false;
      const reply = stopped.parse(
        await rpc.call('session/prompt', {
          sessionId,
          prompt: parts.map(p => ('text' in p ? { type: 'text', text: p.text } : { type: 'image', ...p.image })),
        }),
      );
      const usage = reply.usage && {
        input: reply.usage.inputTokens,
        output: reply.usage.outputTokens,
        cacheRead: reply.usage.cachedReadTokens,
        reasoning: reply.usage.thoughtTokens,
      };
      const end = problem ? ((await exhausted()) ? 'limit' : 'failed') : (ENDS[reply.stopReason] ?? 'failed');
      emit({ type: 'turn', end, ...(usage ? { usage } : {}) });
    };
    const listen = async () => {
      let turn = false;
      for await (const input of inputs) {
        if (input.type === 'result') {
          results.get(input.callId)?.resolve(input);
          results.delete(input.callId);
        } else if (input.type === 'interrupt') rpc.notify('session/cancel', { sessionId });
        else {
          if (turn) throw new BridgeError('invalid_request');
          turn = true;
          prompt(input.parts)
            .finally(() => (turn = false))
            .catch(fail);
        }
      }
    };
    listen().catch(fail);
    await over.promise;
  } finally {
    signal.removeEventListener('abort', abort);
    if (child) await stop(child);
    for (const socket of connections) socket.destroy();
    server.close();
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
