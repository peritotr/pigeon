import { describe, expect, it } from 'vitest';
import { cookieHeader, cookiesFor, MAX_COOKIES, parseSetCookie, sanitizeCookies, storeResponseCookies, type StoredCookie } from './cookieJar';
import { sendWithCookies } from './cookieSend';
import type { PreparedRequest } from './requestBuilder';
import type { HttpResponsePayload } from '../types/http';

const NOW = Date.UTC(2026, 11, 13);
const set = (...values: string[]) => values.map((value) => ({ key: 'Set-Cookie', value }));
const store = (url: string, ...values: string[]) => storeResponseCookies([], url, set(...values), NOW);

describe('parseSetCookie', () => {
  it('reads name, value and attributes', () => {
    expect(parseSetCookie('sid=abc; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=60', 'https://api.example.com/login', NOW)).toEqual({
      name: 'sid', value: 'abc', domain: 'api.example.com', hostOnly: true, path: '/', expires: NOW + 60_000, secure: true, httpOnly: true, sameSite: 'Lax', createdAt: NOW,
    });
  });
  it('defaults the path to the request directory and Max-Age beats Expires', () => {
    const c = parseSetCookie('a=1; Expires=Wed, 01 Jan 2031 00:00:00 GMT; Max-Age=10', 'http://x.test/v1/users/42', NOW);
    expect(c).toMatchObject({ path: '/v1/users', expires: NOW + 10_000 });
    expect(parseSetCookie('a=1; Expires=Wed, 01 Jan 2031 00:00:00 GMT', 'http://x.test/', NOW)?.expires).toBe(Date.UTC(2031, 0, 1));
  });
  it('rejects malformed cookies and domains the host may not set', () => {
    expect(parseSetCookie('novalue', 'http://x.test/')).toBeNull();
    expect(parseSetCookie('=x', 'http://x.test/')).toBeNull();
    expect(parseSetCookie('a=1; Domain=other.test', 'http://api.x.test/')).toBeNull();
    expect(parseSetCookie('a=1; Domain=test', 'http://api.x.test/')).toBeNull();
    expect(parseSetCookie('a=1; Secure', 'http://api.x.test/')).toBeNull();
    expect(parseSetCookie('a=1; Secure', 'http://localhost:3000/')).not.toBeNull();
    expect(parseSetCookie(`a=${'x'.repeat(9000)}`, 'http://x.test/')).toBeNull();
  });
  it('accepts a parent Domain (with or without a leading dot)', () => {
    expect(parseSetCookie('a=1; Domain=.x.test', 'http://api.x.test/', NOW)).toMatchObject({ domain: 'x.test', hostOnly: false });
  });
});

describe('jar', () => {
  it('sends cookies only to matching host, path and scheme, longest path first', () => {
    const jar = store(
      'https://api.x.test/v1/login',
      'host=1; Path=/',
      'parent=2; Domain=x.test; Path=/',
      'deep=3; Path=/v1/orders',
      'sec=4; Path=/; Secure',
    );
    expect(cookieHeader(jar, 'https://api.x.test/v1/orders/9', '', NOW)).toBe('deep=3; host=1; parent=2; sec=4');
    expect(cookieHeader(jar, 'http://api.x.test/', '', NOW)).toBe('host=1; parent=2');
    expect(cookieHeader(jar, 'https://www.x.test/', '', NOW)).toBe('parent=2');
    expect(cookieHeader(jar, 'https://api.x.test/v1/ordersX', '', NOW)).not.toContain('deep');
    expect(cookieHeader(jar, 'https://evil.test/', '', NOW)).toBe('');
  });
  it('replaces by name/domain/path, deletes with Max-Age=0 and drops expired ones', () => {
    let jar = store('http://x.test/', 'a=1; Path=/', 'b=1; Path=/; Max-Age=5');
    jar = storeResponseCookies(jar, 'http://x.test/', set('a=2; Path=/'), NOW + 1000);
    expect(jar.find((c) => c.name === 'a')).toMatchObject({ value: '2', createdAt: NOW });
    expect(cookiesFor(jar, 'http://x.test/', NOW + 6000).map((c) => c.name)).toEqual(['a']);
    jar = storeResponseCookies(jar, 'http://x.test/', set('a=; Path=/; Max-Age=0'), NOW + 2000);
    expect(jar.map((c) => c.name)).toEqual(['b']);
  });
  it('a hand-written Cookie header wins for the same name', () => {
    const jar = store('http://x.test/', 'sid=jar; Path=/', 'theme=dark; Path=/');
    expect(cookieHeader(jar, 'http://x.test/', 'sid=manual', NOW)).toBe('sid=manual; theme=dark');
  });
  it('caps the jar and sanitizes persisted data', () => {
    const many = Array.from({ length: MAX_COOKIES + 5 }, (_, i) => `c${i}=1; Path=/`);
    expect(store('http://x.test/', ...many)).toHaveLength(MAX_COOKIES);
    const ok: StoredCookie = { name: 'a', value: '1', domain: 'X.test', hostOnly: true, path: '/', expires: null, secure: false, httpOnly: false, createdAt: 1 };
    expect(sanitizeCookies([ok, { name: 'expired', value: '', domain: 'x', path: '/', expires: 1 }, null, 'x', { name: 1 }], NOW)).toEqual([{ ...ok, domain: 'x.test' }]);
    expect(sanitizeCookies('nope')).toEqual([]);
  });
});

describe('sendWithCookies', () => {
  const res = (status: number, headers: Array<[string, string]> = [], body = ''): HttpResponsePayload => ({
    status, statusText: '', timeMs: 10, sizeBytes: body.length, headers: headers.map(([key, value]) => ({ key, value })), body, contentType: 'text/plain', isBase64: false,
  });
  const prepared = (patch: Partial<PreparedRequest> = {}): PreparedRequest => ({
    method: 'POST', url: 'https://app.test/login', headers: [['Authorization', 'Bearer t'], ['Content-Type', 'application/json']], body: '{"u":1}', timeoutMs: 1000, followRedirects: true, verifySsl: true, unresolved: [], ...patch,
  });
  const jarOf = (initial: StoredCookie[] = []) => {
    let cookies = initial;
    return { get: () => cookies, set: (c: StoredCookie[]) => (cookies = c), all: () => cookies };
  };

  it('keeps cookies set by a redirect and sends them to the next hop', async () => {
    const jar = jarOf();
    const seen: PreparedRequest[] = [];
    const replies = [
      res(302, [['Location', '/home'], ['Set-Cookie', 'sid=s1; Path=/; HttpOnly']]),
      res(302, [['Location', 'https://cdn.other.test/asset']]),
      res(200, [], 'ok'),
    ];
    const out = await sendWithCookies(prepared(), { jar, send: async (p) => (seen.push(p), replies.shift() as HttpResponsePayload) });
    expect(out).toMatchObject({ finalUrl: 'https://cdn.other.test/asset', redirects: 2, response: { status: 200, timeMs: 30 } });
    expect(seen.every((p) => p.followRedirects === false)).toBe(true);
    // 302 after POST → GET without body; cookie goes to the same site only.
    expect(seen[1]).toMatchObject({ method: 'GET', url: 'https://app.test/home', body: null });
    expect(seen[1].headers).toContainEqual(['Cookie', 'sid=s1']);
    expect(seen[1].headers.find(([k]) => k === 'Content-Type')).toBeUndefined();
    expect(seen[1].headers).toContainEqual(['Authorization', 'Bearer t']);
    // Leaving the origin drops Authorization and the cookie.
    expect(seen[2].headers.find(([k]) => k === 'Authorization' || k === 'Cookie')).toBeUndefined();
    expect(jar.all().map((c) => c.name)).toEqual(['sid']);
  });

  it('307 keeps the method and body; followRedirects=false returns the 3xx', async () => {
    const seen: PreparedRequest[] = [];
    const replies = [res(307, [['Location', '/v2/login']]), res(201)];
    await sendWithCookies(prepared(), { jar: jarOf(), send: async (p) => (seen.push(p), replies.shift() as HttpResponsePayload) });
    expect(seen[1]).toMatchObject({ method: 'POST', body: '{"u":1}' });

    const single = await sendWithCookies(prepared({ followRedirects: false }), { jar: jarOf(), send: async () => res(302, [['Location', '/x']]) });
    expect(single).toMatchObject({ redirects: 0, response: { status: 302 } });
  });

  it('stops after too many redirects', async () => {
    await expect(sendWithCookies(prepared(), { jar: jarOf(), send: async () => res(302, [['Location', '/loop']]) })).rejects.toThrow('Too many redirects');
  });
});
