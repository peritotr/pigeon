/**
 * HTTP Digest authentication (RFC 7616; MD5 and SHA-256, with or without -sess, qop "auth").
 * The first request goes without credentials; a 401 with a Digest challenge is answered once.
 */
import { hash, textBytes, toHex } from './hash';
import type { HttpResponsePayload } from '../types/http';

export interface DigestChallenge {
  realm: string;
  nonce: string;
  qop?: string;
  opaque?: string;
  algorithm: string;
}

/** Parses `WWW-Authenticate: Digest realm="x", nonce="y", qop="auth,auth-int"` (null for other schemes). */
export function parseDigestChallenge(header: string): DigestChallenge | null {
  const m = /^\s*Digest\s+(.*)$/is.exec(header);
  if (!m) return null;
  const params: Record<string, string> = {};
  for (const p of m[1].matchAll(/([a-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/gi)) params[p[1].toLowerCase()] = p[2] !== undefined ? p[2].replace(/\\(.)/g, '$1') : p[3];
  if (!params.nonce) return null;
  return { realm: params.realm ?? '', nonce: params.nonce, qop: params.qop, opaque: params.opaque, algorithm: params.algorithm ?? 'MD5' };
}

/** The Digest challenge of a 401 response, if any (a server may offer several schemes). */
export function digestChallengeOf(res: HttpResponsePayload): DigestChallenge | null {
  if (res.status !== 401) return null;
  for (const h of res.headers) {
    if (h.key.toLowerCase() !== 'www-authenticate') continue;
    const c = parseDigestChallenge(h.value);
    if (c) return c;
  }
  return null;
}

const quote = (s: string) => `"${s.replace(/(["\\])/g, '\\$1')}"`;

/** Authorization header value answering `challenge`. Throws for unsupported algorithms. */
export function digestAuthorization(
  challenge: DigestChallenge,
  creds: { username: string; password: string },
  method: string,
  url: string,
  cnonce: string,
  nc = 1,
): string {
  const algo = challenge.algorithm.toUpperCase();
  const base = algo.replace(/-SESS$/, '');
  if (base !== 'MD5' && base !== 'SHA-256') throw new Error(`Digest algorithm ${challenge.algorithm} is not supported (MD5 and SHA-256 are)`);
  const H = (s: string) => toHex(hash(base === 'MD5' ? 'md5' : 'sha256', textBytes(s)));
  const u = new URL(url);
  const uri = `${u.pathname}${u.search}`;
  let ha1 = H(`${creds.username}:${challenge.realm}:${creds.password}`);
  if (algo.endsWith('-SESS')) ha1 = H(`${ha1}:${challenge.nonce}:${cnonce}`);
  const ha2 = H(`${method.toUpperCase()}:${uri}`);
  const qops = (challenge.qop ?? '').split(',').map((q) => q.trim());
  const qop = qops.includes('auth') ? 'auth' : undefined;
  if (challenge.qop && !qop) throw new Error(`Digest qop "${challenge.qop}" is not supported (auth is)`);
  const ncHex = nc.toString(16).padStart(8, '0');
  const response = qop ? H(`${ha1}:${challenge.nonce}:${ncHex}:${cnonce}:${qop}:${ha2}`) : H(`${ha1}:${challenge.nonce}:${ha2}`);
  const parts = [
    `username=${quote(creds.username)}`,
    `realm=${quote(challenge.realm)}`,
    `nonce=${quote(challenge.nonce)}`,
    `uri=${quote(uri)}`,
    `algorithm=${challenge.algorithm}`,
    `response=${quote(response)}`,
    ...(qop ? [`qop=${qop}`, `nc=${ncHex}`, `cnonce=${quote(cnonce)}`] : []),
    ...(challenge.opaque !== undefined ? [`opaque=${quote(challenge.opaque)}`] : []),
  ];
  return `Digest ${parts.join(', ')}`;
}

function randomCnonce(): string {
  const b = new Uint8Array(8);
  globalThis.crypto.getRandomValues(b);
  return toHex(b);
}

interface DigestSendable {
  method: string;
  url: string;
  headers: Array<[string, string]>;
  digest?: { username: string; password: string };
}

/**
 * Sends; when the request uses Digest auth and the server answers 401 with a Digest challenge,
 * sends once more with the computed Authorization header. Time is the sum of both requests.
 */
export async function sendWithDigest<R extends DigestSendable>(
  request: R,
  send: (r: R) => Promise<HttpResponsePayload>,
  cnonce: () => string = randomCnonce,
): Promise<HttpResponsePayload> {
  const first = await send(request);
  if (!request.digest) return first;
  const challenge = digestChallengeOf(first);
  if (!challenge) return first;
  const authorization = digestAuthorization(challenge, request.digest, request.method, request.url, cnonce());
  const second = await send({ ...request, headers: [...request.headers.filter(([k]) => k.toLowerCase() !== 'authorization'), ['Authorization', authorization]] });
  return { ...second, timeMs: first.timeMs + second.timeMs };
}
