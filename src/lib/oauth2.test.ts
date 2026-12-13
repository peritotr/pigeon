import { describe, expect, it } from 'vitest';
import {
  authorizationHeader,
  buildAuthorizeUrl,
  buildTokenRequest,
  codeChallengeS256,
  createCodeVerifier,
  defaultOAuth2,
  isTokenExpired,
  parseTokenResponse,
} from './oauth2';

const cfg = { ...defaultOAuth2(), authUrl: 'https://id.test/authorize?prompt=login', tokenUrl: 'https://id.test/token', clientId: 'app id', clientSecret: 's:c', scope: 'read write' };

describe('PKCE', () => {
  it('matches the RFC 7636 test vector', async () => {
    expect(await codeChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
  it('creates URL-safe verifiers of valid length', () => {
    const v = createCodeVerifier();
    expect(v).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
  });
});

describe('buildAuthorizeUrl', () => {
  it('adds the code flow parameters and keeps existing ones', () => {
    const u = new URL(buildAuthorizeUrl(cfg, 'http://127.0.0.1:5000/callback', 'st', 'ch'));
    expect(Object.fromEntries(u.searchParams)).toEqual({
      prompt: 'login', response_type: 'code', client_id: 'app id', redirect_uri: 'http://127.0.0.1:5000/callback', scope: 'read write', state: 'st', code_challenge: 'ch', code_challenge_method: 'S256',
    });
  });
});

describe('buildTokenRequest', () => {
  it('sends client credentials in the body by default', () => {
    const r = buildTokenRequest(cfg, { type: 'client_credentials' });
    expect(r.body).toBe('grant_type=client_credentials&scope=read%20write&client_id=app%20id&client_secret=s%3Ac');
    expect(r.headers.find(([k]) => k === 'Authorization')).toBeUndefined();
  });
  it('uses HTTP Basic with form-encoded credentials when configured', () => {
    const r = buildTokenRequest({ ...cfg, clientAuth: 'header' }, { type: 'authorization_code', code: 'c1', redirectUri: 'http://x/cb', verifier: 'v' });
    expect(r.body).toBe('grant_type=authorization_code&code=c1&redirect_uri=http%3A%2F%2Fx%2Fcb&code_verifier=v');
    expect(r.headers).toContainEqual(['Authorization', `Basic ${btoa('app%20id:s%3Ac')}`]);
  });
  it('builds refresh requests', () => {
    expect(buildTokenRequest(cfg, { type: 'refresh_token', refreshToken: 'rt' }).body).toContain('grant_type=refresh_token&refresh_token=rt');
  });
});

describe('parseTokenResponse', () => {
  it('reads JSON and form-encoded responses', () => {
    expect(parseTokenResponse('{"access_token":"a","token_type":"bearer","expires_in":60,"refresh_token":"r"}', 200, 1000)).toEqual({
      accessToken: 'a', tokenType: 'bearer', expiresAt: 61_000, refreshToken: 'r', obtainedAt: 1000,
    });
    expect(parseTokenResponse('access_token=gh&scope=repo&token_type=bearer', 200, 5)).toMatchObject({ accessToken: 'gh', scope: 'repo' });
  });
  it('keeps the previous refresh token when a refresh omits it', () => {
    const prev = { accessToken: 'old', tokenType: 'Bearer', refreshToken: 'keep', obtainedAt: 0 };
    expect(parseTokenResponse('{"access_token":"new"}', 200, 1, prev).refreshToken).toBe('keep');
  });
  it('reports provider errors', () => {
    expect(() => parseTokenResponse('{"error":"invalid_client","error_description":"bad secret"}', 401)).toThrow('Token request failed — invalid_client: bad secret');
    expect(() => parseTokenResponse('<html>', 500)).toThrow('HTTP 500');
  });
});

describe('expiry and header', () => {
  it('treats tokens expiring within the skew as expired', () => {
    const t = { accessToken: 'a', tokenType: 'Bearer', obtainedAt: 0, expiresAt: 100_000 };
    expect(isTokenExpired(t, 60_000)).toBe(false);
    expect(isTokenExpired(t, 75_000)).toBe(true);
    expect(isTokenExpired({ ...t, expiresAt: undefined }, 1e12)).toBe(false);
    expect(authorizationHeader({ ...t, tokenType: 'bearer' })).toBe('Bearer a');
    expect(authorizationHeader({ ...t, tokenType: 'MAC' })).toBe('MAC a');
  });
});
