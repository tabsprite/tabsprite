// Sets up Google's Antigravity CLI, `agy`, for this user: finds or installs it, and lets it sign in. The program is
// Google's own, unmodified; it names the address to sign in at, receives the callback and keeps the credentials
// itself. TabSprite never reads them, and gets only whether `agy` is signed in and to which account.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, link, lstat, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { z } from 'zod';
import { BridgeError, checkGoogleAuthorization, checkGoogleVerification, email } from '../bridge-protocol/index.ts';
import type { AgentTask, PlanOperation, Result } from '../bridge-protocol/index.ts';
import { runTask } from './antigravity-run.ts';
import { log } from './log.ts';
import type { Handler, Helper, Inputs, Send } from './port.ts';

// What https://antigravity.google/cli/install.sh reads.
const MANIFEST = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_arm64.json';
const release = z.object({
  version: z.string().regex(/^[\w.-]{1,64}$/),
  url: z.string().regex(/^https:\/\/storage\.googleapis\.com\/[\w./-]+\.tar\.gz$/),
  sha512: z.string().regex(/^[a-f0-9]{128}$/),
});
const MAX_DOWNLOAD = 512 * 1024 * 1024;
// The binary's own designated requirement: a Developer ID signature of Google's team.
const REQUIREMENT =
  'identifier cli and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and ' +
  'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = EQHXZ8M8AV';

// `agy models` prints an id and a name on each line, and `agy usage --json` what is left of each limit.
const MODEL_LINE = /^([a-z][a-z0-9.-]{0,63})\t/;
const bucket = z.object({
  id: z.string(),
  window: z.string().optional(),
  disabled: z.boolean().optional(),
  remaining_fraction: z.number().optional(),
  reset_time: z.iso.datetime().optional().catch(undefined),
});
const quota = z.object({
  command: z.object({ data: z.object({ groups: z.array(z.object({ buckets: z.array(bucket) })) }) }),
});

// `agy login --status` says who is signed in.
const ACCOUNT = /^Signed in as (\S+)/m;
// `agy login` names the page to verify an account on in its error. The callback page says "complete" even then.
const VERIFY = /^Error: .*\bverif.*\((https:\/\/[^\s()]+)\)/im;

type Status = Result['antigravity.status'];
interface Options {
  request?: typeof fetch;
  verify?: (binary: string, signal: AbortSignal) => Promise<boolean>;
  /** Places to look after the user's own `~/.local/bin`. */
  others?: string[];
  /** The command `agy` starts to reach a task's browser tools; the socket's path is added to it. */
  relay?: string[];
}

/** The exit code and output of a program. Rejects when it cannot start or the operation is cancelled. */
function run(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  watch?: (output: string) => void,
) {
  return new Promise<{ code: number; output: string; errors: string }>((resolve, reject) => {
    const child = execFile(file, args, { env, signal, encoding: 'utf8' }, (error, output, errors) => {
      if (!error) resolve({ code: 0, output, errors });
      else if (typeof error.code === 'number') resolve({ code: error.code, output, errors });
      else reject(error);
    });
    if (watch) child.stdout?.on('data', watch);
    child.stdin?.end();
  });
}

async function signedByGoogle(binary: string, signal: AbortSignal) {
  const args = ['--verify', '--strict', '-R=' + REQUIREMENT, binary];
  return (await run('/usr/bin/codesign', args, {}, signal)).code === 0;
}

export class Antigravity {
  readonly #home: string;
  readonly #request: typeof fetch;
  readonly #verify: NonNullable<Options['verify']>;
  readonly #others: string[];
  readonly #relay: string[];

  constructor(home: string, { request = fetch, verify = signedByGoogle, others, relay = [] }: Options = {}) {
    this.#relay = relay;
    this.#home = home;
    this.#request = request;
    this.#verify = verify;
    // The Antigravity app keeps a copy of its own; the rest is Homebrew's.
    this.#others = others ?? [join(home, '.gemini/bin/agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy'];
  }

  get #target() {
    return join(this.#home, '.local/bin/agy');
  }

  /**
   * The home folder of a Chrome profile's own sign-in, or the user's. `agy` looks for its sign-in there, and has no
   * option for another place. macOS finds no keychain in it, so `agy` is told to use its own file storage.
   */
  #homeOf(profile?: string) {
    return profile ? join(this.#home, 'Library/Application Support/TabSprite/Antigravity', profile) : this.#home;
  }

  // Nothing else of Chrome's environment: an API key or an endpoint there would change which account `agy` uses.
  #env(profile?: string): NodeJS.ProcessEnv {
    const { PATH = '/usr/bin:/bin', USER, LOGNAME, TMPDIR, LANG } = process.env;
    const own = profile ? { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' } : {};
    return { HOME: this.#homeOf(profile), PATH, USER, LOGNAME, TMPDIR, LANG, ...own };
  }

  async #agy(binary: string, args: string[], signal: AbortSignal, profile?: string) {
    if (profile) await mkdir(this.#homeOf(profile), { recursive: true, mode: 0o700 });
    return run(binary, args, this.#env(profile), signal);
  }

  async #find(signal: AbortSignal) {
    for (const path of [this.#target, ...this.#others]) {
      if ((await lstat(path).catch(() => null)) && (await this.#verify(path, signal))) return path;
    }
    return undefined;
  }

  async #signedIn(signal: AbortSignal, profile?: string) {
    const binary = await this.#find(signal);
    if (!binary) throw new BridgeError('unavailable');
    if ((await this.#agy(binary, ['login', '--status'], signal, profile)).code) throw new BridgeError('auth_required');
    return binary;
  }

  /** The ids of the models this account can use. */
  async models(signal: AbortSignal, profile?: string): Promise<Result['antigravity.models']> {
    const { code, output } = await this.#agy(await this.#signedIn(signal, profile), ['models'], signal, profile);
    const models = output.split('\n').flatMap(line => MODEL_LINE.exec(line)?.[1] ?? []);
    if (code || !models.length) throw new BridgeError('upstream_error');
    return { models };
  }

  /** The limits that apply to Gemini models. Asking uses none of them. */
  async #limits(binary: string, signal: AbortSignal, profile?: string) {
    const { output } = await this.#agy(binary, ['usage', '--json'], signal, profile);
    return quota
      .parse(JSON.parse(output))
      .command.data.groups.flatMap(g => g.buckets)
      .flatMap(({ id, window, disabled, remaining_fraction: remaining, reset_time: resetsAt }) =>
        id.startsWith('gemini-') && !disabled && remaining !== undefined ? [{ window, remaining, resetsAt }] : [],
      );
  }

  async usage(signal: AbortSignal, profile?: string): Promise<Result['antigravity.usage']> {
    const limits = await this.#limits(await this.#signedIn(signal, profile), signal, profile);
    return {
      limits: limits.flatMap(({ window, remaining, resetsAt }) =>
        window === '5h' || window === 'weekly'
          ? [{ window, remaining: Math.min(1, Math.max(0, remaining)), ...(resetsAt ? { resetsAt } : {}) }]
          : [],
      ),
    };
  }

  async run(task: AgentTask, signal: AbortSignal, send: Send, inputs: Inputs, profile?: string): Promise<void> {
    const binary = await this.#signedIn(signal, profile);
    const exhausted = () =>
      this.#limits(binary, signal, profile).then(
        limits => limits.some(l => l.remaining <= 0),
        () => false,
      );
    const env = this.#env(profile);
    const signIn = profile && join(this.#homeOf(profile), '.gemini/antigravity-cli');
    await runTask({ binary, env, signIn, relay: this.#relay, task, signal, send, inputs, exhausted });
  }

  async status(signal: AbortSignal, profile?: string): Promise<Status> {
    const binary = await this.#find(signal);
    if (!binary) return { installed: false };
    const version = await this.#agy(binary, ['--version'], signal, profile);
    if (version.code) throw new BridgeError('unavailable');
    const { code, output } = await this.#agy(binary, ['login', '--status'], signal, profile);
    const account = profile && !code ? email.safeParse(ACCOUNT.exec(output)?.[1]).data : undefined;
    return { installed: true, version: version.output.trim(), signedIn: code === 0, ...(account ? { account } : {}) };
  }

  async install(signal: AbortSignal, profile?: string): Promise<Status> {
    if (await this.#find(signal)) return this.status(signal, profile);
    // Something of that name is there, and it is not Google's. It is not ours to replace.
    if (await lstat(this.#target).catch(() => null)) throw new BridgeError('forbidden');
    const response = await this.#request(MANIFEST, { redirect: 'error', signal });
    if (!response.ok) throw new BridgeError('upstream_error');
    const { url, sha512 } = release.parse(await response.json());
    const directory = join(this.#home, '.local/bin');
    await mkdir(directory, { recursive: true });
    // On the destination's volume, so that the finished program appears in one step.
    const stage = await mkdtemp(join(directory, '.agy-'));
    try {
      const archive = join(stage, 'agy.tar.gz');
      if ((await this.#download(url, archive, signal)) !== sha512) throw new BridgeError('forbidden');
      const tar = await run('/usr/bin/tar', ['-xzf', archive, '-C', stage, 'antigravity'], {}, signal);
      const binary = join(stage, 'antigravity');
      if (tar.code || !(await lstat(binary)).isFile()) throw new BridgeError('upstream_error');
      if (!(await this.#verify(binary, signal))) throw new BridgeError('forbidden');
      await chmod(binary, 0o755);
      // Files made under Chrome can carry its quarantine mark, which would stop a command line program from starting.
      // Google's installer clears it as well; here the signature has been checked first.
      await run('/usr/bin/xattr', ['-d', 'com.apple.quarantine', binary], {}, signal);
      signal.throwIfAborted();
      // Unlike a rename, a link never replaces a file that appeared in the meantime.
      await link(binary, this.#target).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    log('antigravity_installed');
    return this.status(signal, profile);
  }

  async #download(url: string, file: string, signal: AbortSignal) {
    const response = await this.#request(url, { redirect: 'error', signal });
    if (!response.ok || !response.body) throw new BridgeError('upstream_error');
    const hash = createHash('sha512');
    let size = 0;
    const digest = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        hash.update(chunk);
        done(size > MAX_DOWNLOAD ? new BridgeError('too_large') : null, chunk);
      },
    });
    const body = Readable.fromWeb(response.body as ReadableStream);
    await pipeline(body, digest, createWriteStream(file, { mode: 0o600, flags: 'wx' }), { signal });
    return hash.digest('hex');
  }

  /**
   * `agy login` needs no terminal: it opens the default browser and waits for the callback on a loopback port. For a
   * Chrome profile, that profile opens the page instead.
   */
  async signIn(signal: AbortSignal, profile?: string, send?: Send): Promise<Status> {
    const before = await this.status(signal, profile);
    if (!before.installed) throw new BridgeError('unavailable');
    if (before.signedIn) return before;
    const binary = await this.#find(signal);
    if (!binary) throw new BridgeError('unavailable');
    // Its output has the sign-in address, which is never logged.
    const { code } =
      profile && send
        ? await this.#signInHere(binary, profile, signal, send)
        : await this.#agy(binary, ['login'], signal, profile);
    if (code) throw new BridgeError('auth_denied');
    return this.status(signal, profile);
  }

  /**
   * Sends Chrome the address `agy` prints. `agy` starts `open` for the default browser, and finds one that does
   * nothing. When Google wants the account verified first, Chrome gets the address of that page too.
   */
  async #signInHere(binary: string, profile: string, signal: AbortSignal, send: Send) {
    const folder = await mkdtemp(join(tmpdir(), 'tabsprite-open-'));
    const refused = new AbortController();
    let output = '';
    let found = false;
    const watch = (chunk: string) => {
      output += chunk;
      const address = /https:\/\/\S+(?=\s)/.exec(output)?.[0];
      if (found || !address) return;
      found = true;
      if (!checkGoogleAuthorization(address)) return refused.abort();
      send('authorize', address).catch(() => refused.abort());
    };
    try {
      await symlink('/usr/bin/true', join(folder, 'open'));
      const env = this.#env(profile);
      env.PATH = `${folder}:${env.PATH}`;
      const ended = await run(binary, ['login'], env, AbortSignal.any([signal, refused.signal]), watch);
      const verify = ended.code ? VERIFY.exec(`${ended.errors}\n${ended.output}`)?.[1] : undefined;
      if (!found || !verify || !checkGoogleVerification(verify)) return ended;
      await send('authorize', verify);
      throw new BridgeError('verification_required');
    } catch (error) {
      throw refused.signal.aborted ? new BridgeError('upstream_error') : error;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  /** Only a profile's own sign-in: the user's belongs to `agy` in the Terminal and to the Antigravity app too. */
  async signOut(signal: AbortSignal, profile?: string): Promise<Status> {
    const binary = await this.#find(signal);
    if (!binary) throw new BridgeError('unavailable');
    if (!profile) throw new BridgeError('invalid_request');
    await this.#agy(binary, ['logout'], signal, profile);
    const after = await this.status(signal, profile);
    if (after.installed && after.signedIn) throw new BridgeError('upstream_error');
    return after;
  }
}

/** Sends each operation to the part of the helper that serves it. */
export function route(antigravity: Antigravity, plan: Handler<PlanOperation>): Helper {
  return (op, signal, send, inputs) => {
    switch (op.method) {
      case 'antigravity.status':
        return antigravity.status(signal, op.params.profile);
      case 'antigravity.install':
        return antigravity.install(signal, op.params.profile);
      case 'antigravity.signIn':
        return antigravity.signIn(signal, op.params.profile, send);
      case 'antigravity.signOut':
        return antigravity.signOut(signal, op.params.profile);
      case 'antigravity.models':
        return antigravity.models(signal, op.params.profile);
      case 'antigravity.usage':
        return antigravity.usage(signal, op.params.profile);
      case 'antigravity.run':
        return antigravity.run(op.params, signal, send, inputs, op.params.profile);
      default:
        return plan(op, signal, send);
    }
  };
}
