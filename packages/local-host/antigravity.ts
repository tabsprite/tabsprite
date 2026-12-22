// Sets up Google's Antigravity CLI, `agy`, for this user: finds or installs it, and lets it sign in. The program is
// Google's own, unmodified; it opens the browser, receives the callback and keeps the credentials itself. TabSprite
// never reads them, and gets only whether `agy` is signed in.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, link, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { z } from 'zod';
import { BridgeError } from '../bridge-protocol/index.ts';
import type { PlanOperation, Result } from '../bridge-protocol/index.ts';
import { log } from './log.ts';
import type { Handler } from './port.ts';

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

type Status = Result['antigravity.status'];
interface Options {
  request?: typeof fetch;
  verify?: (binary: string, signal: AbortSignal) => Promise<boolean>;
  /** Places to look after the user's own `~/.local/bin`. */
  others?: string[];
}

/** The exit code and output of a program. Rejects when it cannot start or the operation is cancelled. */
function run(file: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) {
  return new Promise<{ code: number; output: string }>((resolve, reject) => {
    const child = execFile(file, args, { env, signal, encoding: 'utf8' }, (error, output) => {
      if (!error) resolve({ code: 0, output });
      else if (typeof error.code === 'number') resolve({ code: error.code, output });
      else reject(error);
    });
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

  constructor(home: string, { request = fetch, verify = signedByGoogle, others }: Options = {}) {
    this.#home = home;
    this.#request = request;
    this.#verify = verify;
    // The Antigravity app keeps a copy of its own; the rest is Homebrew's.
    this.#others = others ?? [join(home, '.gemini/bin/agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy'];
  }

  get #target() {
    return join(this.#home, '.local/bin/agy');
  }

  // Nothing else of Chrome's environment: an API key or an endpoint there would change which account `agy` uses.
  #agy(binary: string, args: string[], signal: AbortSignal) {
    const { PATH = '/usr/bin:/bin', USER, LOGNAME, TMPDIR, LANG } = process.env;
    return run(binary, args, { HOME: this.#home, PATH, USER, LOGNAME, TMPDIR, LANG }, signal);
  }

  async #find(signal: AbortSignal) {
    for (const path of [this.#target, ...this.#others]) {
      if ((await lstat(path).catch(() => null)) && (await this.#verify(path, signal))) return path;
    }
    return undefined;
  }

  async status(signal: AbortSignal): Promise<Status> {
    const binary = await this.#find(signal);
    if (!binary) return { installed: false };
    const version = await this.#agy(binary, ['--version'], signal);
    if (version.code) throw new BridgeError('unavailable');
    const { code } = await this.#agy(binary, ['login', '--status'], signal);
    return { installed: true, version: version.output.trim(), signedIn: code === 0 };
  }

  async install(signal: AbortSignal): Promise<Status> {
    if (await this.#find(signal)) return this.status(signal);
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
    return this.status(signal);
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

  /** `agy login` needs no terminal: it opens the default browser and waits for the callback on a loopback port. */
  async signIn(signal: AbortSignal): Promise<Status> {
    const before = await this.status(signal);
    if (!before.installed) throw new BridgeError('unavailable');
    if (before.signedIn) return before;
    const binary = await this.#find(signal);
    if (!binary) throw new BridgeError('unavailable');
    // Its output has the sign-in address. It is dropped here, neither logged nor sent to Chrome.
    const { code } = await this.#agy(binary, ['login'], signal);
    if (code) throw new BridgeError('auth_denied');
    return this.status(signal);
  }
}

/** Sends each operation to the part of the host that serves it. */
export function route(antigravity: Antigravity, plan: Handler<PlanOperation>): Handler {
  return (op, signal, send) => {
    switch (op.method) {
      case 'antigravity.status':
        return antigravity.status(signal);
      case 'antigravity.install':
        return antigravity.install(signal);
      case 'antigravity.signIn':
        return antigravity.signIn(signal);
      default:
        return plan(op, signal, send);
    }
  };
}
