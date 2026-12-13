import type { OAuth2Config, OAuth2Token } from '../types/workspace';

/** All fields with {{variables}} resolved. */
export function resolveOAuth2(c: OAuth2Config, resolve: (s: string) => string): OAuth2Config {
  return {
    ...c,
    authUrl: resolve(c.authUrl).trim(),
    tokenUrl: resolve(c.tokenUrl).trim(),
    clientId: resolve(c.clientId).trim(),
    clientSecret: resolve(c.clientSecret),
    scope: resolve(c.scope).trim(),
    audience: resolve(c.audience).trim(),
  };
}

/** Token cache key: tokens are shared by every request using the same (resolved) client and scope. */
export function oauth2CacheKey(c: OAuth2Config): string {
  return JSON.stringify([c.grantType, c.tokenUrl, c.clientId, c.scope, c.audience]);
}

export function defaultOAuth2(): OAuth2Config {
  return { grantType: 'authorization_code', authUrl: '', tokenUrl: '', clientId: '', clientSecret: '', scope: '', audience: '', usePkce: true, clientAuth: 'body' };
}

function base64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** RFC 7636: 43–128 char verifier from unreserved characters. */
export function createCodeVerifier(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(48)));
}

export async function codeChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export function createState(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(16)));
}

export function buildAuthorizeUrl(c: OAuth2Config, redirectUri: string, state: string, challenge?: string): string {
  const url = new URL(c.authUrl);
  const p = url.searchParams;
  p.set('response_type', 'code');
  p.set('client_id', c.clientId);
  p.set('redirect_uri', redirectUri);
  if (c.scope.trim()) p.set('scope', c.scope.trim());
  if (c.audience.trim()) p.set('audience', c.audience.trim());
  p.set('state', state);
  if (challenge) {
    p.set('code_challenge', challenge);
    p.set('code_challenge_method', 'S256');
  }
  return url.toString();
}

export interface TokenRequest {
  headers: Array<[string, string]>;
  body: string;
}

const enc = encodeURIComponent;

function form(params: Record<string, string | undefined>): string {
  return Object.entries(params)
    .filter((e): e is [string, string] => e[1] !== undefined && e[1] !== '')
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .join('&');
}

/** Token endpoint request for a grant (client auth via Basic header or body, per RFC 6749 §2.3.1). */
export function buildTokenRequest(
  c: OAuth2Config,
  grant: { type: 'client_credentials' } | { type: 'authorization_code'; code: string; redirectUri: string; verifier?: string } | { type: 'refresh_token'; refreshToken: string },
): TokenRequest {
  const headers: Array<[string, string]> = [
    ['Content-Type', 'application/x-www-form-urlencoded'],
    ['Accept', 'application/json'],
  ];
  const clientInBody = c.clientAuth === 'body' || !c.clientSecret;
  if (!clientInBody) {
    const basic = btoa(unescape(encodeURIComponent(`${enc(c.clientId)}:${enc(c.clientSecret)}`)));
    headers.push(['Authorization', `Basic ${basic}`]);
  }
  const client = clientInBody ? { client_id: c.clientId, client_secret: c.clientSecret || undefined } : {};
  let params: Record<string, string | undefined>;
  if (grant.type === 'client_credentials') {
    params = { grant_type: 'client_credentials', scope: c.scope.trim(), audience: c.audience.trim(), ...client };
  } else if (grant.type === 'authorization_code') {
    params = { grant_type: 'authorization_code', code: grant.code, redirect_uri: grant.redirectUri, code_verifier: grant.verifier, ...client };
  } else {
    params = { grant_type: 'refresh_token', refresh_token: grant.refreshToken, scope: c.scope.trim(), ...client };
  }
  return { headers, body: form(params) };
}

/** Parses a token endpoint response (JSON, or form-encoded as some providers return). */
export function parseTokenResponse(body: string, status: number, now = Date.now(), previous?: OAuth2Token): OAuth2Token {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(body) as Record<string, unknown>;
  } catch {
    data = Object.fromEntries(new URLSearchParams(body));
  }
  if (status >= 400 || data.error || !data.access_token) {
    const err = [data.error, data.error_description].filter(Boolean).join(': ');
    throw new Error(err ? `Token request failed — ${err}` : `Token request failed (HTTP ${status})`);
  }
  const expiresIn = Number(data.expires_in);
  return {
    accessToken: String(data.access_token),
    tokenType: typeof data.token_type === 'string' && data.token_type ? data.token_type : 'Bearer',
    ...(Number.isFinite(expiresIn) && expiresIn > 0 ? { expiresAt: now + expiresIn * 1000 } : {}),
    // Refresh responses may omit the refresh token: keep the previous one.
    ...(data.refresh_token ? { refreshToken: String(data.refresh_token) } : previous?.refreshToken ? { refreshToken: previous.refreshToken } : {}),
    ...(data.scope ? { scope: String(data.scope) } : {}),
    obtainedAt: now,
  };
}

/** Expired, or expiring within `skewMs`. Tokens without an expiry never expire here. */
export function isTokenExpired(t: OAuth2Token, now = Date.now(), skewMs = 30_000): boolean {
  return t.expiresAt !== undefined && t.expiresAt - skewMs <= now;
}

/** Bearer → "Bearer"; other token types are passed through as given. */
export function authorizationHeader(t: OAuth2Token): string {
  const type = /^bearer$/i.test(t.tokenType) ? 'Bearer' : t.tokenType;
  return `${type} ${t.accessToken}`;
}
