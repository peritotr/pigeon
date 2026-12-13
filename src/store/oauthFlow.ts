import { tlsFor } from '../lib/certificates';
import {
  buildAuthorizeUrl,
  buildTokenRequest,
  codeChallengeS256,
  createCodeVerifier,
  createState,
  isTokenExpired,
  oauth2CacheKey,
  parseTokenResponse,
  resolveOAuth2,
  type TokenRequest,
} from '../lib/oauth2';
import { newId } from '../lib/ids';
import { http, oauth } from '../lib/platform';
import { resolveString } from '../lib/variableResolver';
import type { AuthConfig, OAuth2Config, OAuth2Token, RequestDefinition } from '../types/workspace';
import { currentScope } from './useEnvStore';
import { useOAuthStore } from './useOAuthStore';
import { useSettingsStore } from './useSettingsStore';

/** The auth a request actually uses ("Inherit" → its collection/folder's). */
export function effectiveAuth(request: RequestDefinition, inherited?: AuthConfig | null): AuthConfig | null {
  return request.auth.type === 'inherit' ? (inherited ?? null) : request.auth;
}

function resolved(c: OAuth2Config): OAuth2Config {
  const scope = currentScope();
  return resolveOAuth2(c, (s) => resolveString(s, scope));
}

export function tokenKey(c: OAuth2Config): string {
  return oauth2CacheKey(resolved(c));
}

/** Cached token for an auth config (may be expired); synchronous, for code generation / cURL. */
export function cachedToken(auth: AuthConfig | null | undefined): OAuth2Token | null {
  if (auth?.type !== 'oauth2' || !auth.oauth2) return null;
  return useOAuthStore.getState().tokens[tokenKey(auth.oauth2)] ?? null;
}

function requireFields(c: OAuth2Config) {
  const missing = [!c.tokenUrl && 'Access Token URL', !c.clientId && 'Client ID', c.grantType === 'authorization_code' && !c.authUrl && 'Auth URL'].filter(Boolean);
  if (missing.length) throw new Error(`OAuth 2.0: ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} required`);
}

async function postToken(c: OAuth2Config, req: TokenRequest, previous?: OAuth2Token): Promise<OAuth2Token> {
  const settings = useSettingsStore.getState().settings;
  const res = await http.send({
    requestId: newId(),
    method: 'POST',
    url: c.tokenUrl,
    headers: Object.fromEntries(req.headers),
    body: req.body,
    timeoutMs: settings.timeoutMs,
    followRedirects: settings.followRedirects,
    verifySsl: settings.verifySsl,
    tls: tlsFor(c.tokenUrl, settings.certificates),
  });
  return parseTokenResponse(res.body, res.status, Date.now(), previous);
}

/**
 * "Get New Access Token": client credentials directly; authorization code via the browser sign-in
 * (PKCE when enabled), then the code exchange. The token is cached for every request sharing the config.
 */
export async function getNewAccessToken(config: OAuth2Config, signal?: AbortSignal): Promise<OAuth2Token> {
  const c = resolved(config);
  requireFields(c);
  let token: OAuth2Token;
  if (c.grantType === 'client_credentials') {
    token = await postToken(c, buildTokenRequest(c, { type: 'client_credentials' }));
  } else {
    const verifier = c.usePkce ? createCodeVerifier() : undefined;
    const challenge = verifier ? await codeChallengeS256(verifier) : undefined;
    const state = createState();
    const callback = new URL(await oauth.authorize((redirectUri) => buildAuthorizeUrl(c, redirectUri, state, challenge), signal));
    const p = callback.searchParams;
    if (p.get('error')) throw new Error(`Authorization failed — ${[p.get('error'), p.get('error_description')].filter(Boolean).join(': ')}`);
    if (p.get('state') !== state) throw new Error('Authorization failed — the state parameter did not match');
    const code = p.get('code');
    if (!code) throw new Error('Authorization failed — no code in the redirect');
    token = await postToken(c, buildTokenRequest(c, { type: 'authorization_code', code, redirectUri: `${callback.origin}${callback.pathname}`, verifier }));
  }
  await useOAuthStore.getState().setToken(oauth2CacheKey(c), token);
  return token;
}

/**
 * Token to send with a request, without user interaction: a valid cached token, else a refresh,
 * else (client credentials) a new one. Returns `{ token: null, note }` when the user must sign in.
 */
export async function tokenForSend(auth: AuthConfig | null | undefined): Promise<{ token: OAuth2Token | null; note?: string }> {
  if (auth?.type !== 'oauth2' || !auth.oauth2) return { token: null };
  const c = resolved(auth.oauth2);
  const key = oauth2CacheKey(c);
  const cached = useOAuthStore.getState().tokens[key];
  if (cached && !isTokenExpired(cached)) return { token: cached };
  try {
    if (cached?.refreshToken) {
      const token = await postToken(c, buildTokenRequest(c, { type: 'refresh_token', refreshToken: cached.refreshToken }), cached);
      await useOAuthStore.getState().setToken(key, token);
      return { token };
    }
    if (c.grantType === 'client_credentials') return { token: await getNewAccessToken(auth.oauth2) };
  } catch (e) {
    return { token: null, note: e instanceof Error ? e.message : String(e) };
  }
  return { token: null, note: cached ? 'OAuth 2.0 token expired — get a new one in the Auth tab' : 'No OAuth 2.0 token yet — use Get New Access Token in the Auth tab' };
}
