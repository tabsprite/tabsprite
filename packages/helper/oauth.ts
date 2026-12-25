import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { z } from 'zod';
import { log } from './log.ts';
import { messages } from './messages.ts';
import { AUTHORIZE, BridgeError, RESOURCE, SCOPES, email, issuedClient } from '../bridge-protocol/index.ts';
import type { Send } from './port.ts';

const ISSUER = 'https://auth.openai.com';
export const TOKEN = ISSUER + '/api/accounts/oauth/token';
export const REVOKE = ISSUER + '/api/accounts/oauth/revoke';
const JWKS = ISSUER + '/.well-known/jwks.json';
const random = () => randomBytes(32).toString('base64url');

// No callback data appears in the response, including when OpenAI refuses consent.
export async function authorize(host: string, client: string | undefined, signal: AbortSignal, send: Send) {
  const state = random(),
    nonce = random(),
    verifier = random();
  const callback = Promise.withResolvers<{ code: string; client: string }>();
  let redirect = '';
  let consumed = false;
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    if (!redirect || !req.url?.startsWith('/auth/callback?')) {
      res.writeHead(400).end();
      return;
    }
    const url = new URL(req.url, redirect);
    const q = url.searchParams;
    if (
      consumed ||
      req.method !== 'GET' ||
      req.headers.host !== new URL(redirect).host ||
      url.origin + url.pathname !== redirect ||
      q.size !== new Set(q.keys()).size ||
      q.get('state') !== state
    ) {
      res.writeHead(400).end();
      return;
    }
    consumed = true;
    const selected = issuedClient.safeParse(q.get('client_id') ?? client);
    const code = q.get('code');
    if (
      q.has('error') ||
      !code ||
      !selected.success ||
      (client && selected.data !== client) ||
      (q.has('iss') && q.get('iss') !== ISSUER)
    ) {
      res.writeHead(400).end();
      log('callback_refused', {
        error: q.has('error'),
        code: !!code,
        client: selected.success,
        sameClient: !client || selected.data === client,
        issuer: !q.has('iss') || q.get('iss') === ISSUER,
      });
      callback.reject(new BridgeError('auth_denied'));
      return;
    }
    const language = req.headers['accept-language']?.split(',')[0] ?? '';
    const catalogue = messages(language);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(catalogue['chatgpt.return']);
    log('callback_accepted');
    callback.resolve({ code, client: selected.data });
  });
  const abort = () => callback.reject(signal.reason);
  // Consume an abort even if it races opening the authorization tab.
  void callback.promise.catch(() => undefined);
  signal.throwIfAborted();
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal });
    const address = server.address();
    if (!address || typeof address === 'string') throw new BridgeError('unavailable');
    redirect = 'http://127.0.0.1:' + address.port + '/auth/callback';
    const params = new URLSearchParams({
      client_id: client ?? 'dynamic_agent_client',
      ...(!client ? { agent_name_hint: 'TabSprite' } : {}),
      ext_agent_host_id: 'urn:uuid:' + host,
      response_type: 'code',
      redirect_uri: redirect,
      scope: SCOPES,
      resource: RESOURCE,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    signal.addEventListener('abort', abort, { once: true });
    signal.throwIfAborted();
    await send('authorize', AUTHORIZE + '?' + params);
    log('authorize_sent', { returning: !!client });
    return { ...(await callback.promise), redirect, nonce, verifier };
  } finally {
    signal.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  }
}

const header = z.object({ alg: z.literal('RS256'), kid: z.string().min(1), crit: z.never().optional() });
const claims = z.object({
  iss: z.literal(ISSUER),
  // One audience may arrive as a string or as an array. More than one is refused.
  aud: z.union([z.string(), z.tuple([z.string()]).transform(([only]) => only)]),
  sub: z.string().min(1),
  // Only shown to the user. An account without a usable one still signs in.
  email: email.optional().catch(undefined),
  exp: z.number(),
  nonce: z.string(),
  nbf: z.number().optional(),
});
const jwks = z.object({
  keys: z.array(
    z.object({
      kid: z.string(),
      kty: z.string(),
      alg: z.string().optional(),
      use: z.string().optional(),
      n: z.string().optional(),
      e: z.string().optional(),
    }),
  ),
});
const decode = (segment: string): unknown => JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));

export async function validateIdentity(
  fetcher: typeof fetch,
  token: string,
  client: string,
  nonce: string,
  signal: AbortSignal,
) {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(s => !/^[-_A-Za-z0-9]+$/.test(s))) throw new BridgeError('auth_denied');
  const [head, body, sig] = parts;
  const { kid } = header.parse(decode(head));
  const response = await fetcher(JWKS, { signal, redirect: 'error' });
  if (!response.ok) throw new BridgeError('unavailable');
  const key = jwks
    .parse(await response.json())
    .keys.find(k => k.kid === kid && k.kty === 'RSA' && (!k.alg || k.alg === 'RS256') && (!k.use || k.use === 'sig'));
  if (
    !key?.n ||
    !key.e ||
    !verify(
      'RSA-SHA256',
      Buffer.from(head + '.' + body),
      createPublicKey({ format: 'jwk', key: { kty: 'RSA', n: key.n, e: key.e } }),
      Buffer.from(sig, 'base64url'),
    )
  )
    throw new BridgeError('auth_denied');
  const payload = claims.parse(decode(body));
  const now = Date.now() / 1000;
  if (payload.aud !== client || payload.nonce !== nonce || payload.exp <= now || (payload.nbf ?? 0) > now + 60)
    throw new BridgeError('auth_denied');
  return { sub: payload.sub, email: payload.email };
}
