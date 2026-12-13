/**
 * Cookie jar (RFC 6265 subset): stores Set-Cookie values per domain/path and builds the Cookie
 * header for later requests. Pure functions over a plain array so the app, the web build and the
 * CLI share one implementation.
 */

export interface StoredCookie {
  name: string;
  value: string;
  /** Lower-case host, without a leading dot. */
  domain: string;
  /** True when Set-Cookie had no Domain attribute: only this exact host gets the cookie. */
  hostOnly: boolean;
  path: string;
  /** Epoch ms; null for a session cookie. */
  expires: number | null;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: string;
  createdAt: number;
}

/** Keeps a misbehaving server from growing the jar without bound. */
export const MAX_COOKIES = 1000;
const MAX_COOKIE_BYTES = 8192;

function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

const isIp = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');

/** RFC 6265 § 5.1.3. */
export function domainMatches(host: string, domain: string): boolean {
  if (host === domain) return true;
  return !isIp(host) && host.endsWith(`.${domain}`);
}

/** RFC 6265 § 5.1.4 default-path: the directory of the request path. */
function defaultPath(url: URL): string {
  const p = url.pathname;
  if (!p.startsWith('/')) return '/';
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

/** RFC 6265 § 5.1.4. */
export function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/';
}

/**
 * One Set-Cookie header → a cookie, or null when it must be ignored (malformed, too large, or a
 * Domain the request host may not set). An expired cookie is returned with `expires` in the past:
 * storing it deletes the existing one.
 */
export function parseSetCookie(header: string, requestUrl: string, now = Date.now()): StoredCookie | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (header.length > MAX_COOKIE_BYTES) return null;
  const [pair, ...attrs] = header.split(';');
  const eq = pair.indexOf('=');
  if (eq < 0) return null;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (!name || /[\s=]/.test(name)) return null;

  const host = hostOf(url);
  const cookie: StoredCookie = { name, value, domain: host, hostOnly: true, path: defaultPath(url), expires: null, secure: false, httpOnly: false, createdAt: now };
  let maxAge: number | null = null;
  let expires: number | null = null;
  for (const raw of attrs) {
    const i = raw.indexOf('=');
    const key = (i < 0 ? raw : raw.slice(0, i)).trim().toLowerCase();
    const val = i < 0 ? '' : raw.slice(i + 1).trim();
    switch (key) {
      case 'domain': {
        const d = val.replace(/^\./, '').toLowerCase();
        if (!d) break;
        // A host may only set cookies for itself or a parent domain, never for a bare TLD.
        if (!domainMatches(host, d) || (!d.includes('.') && d !== host)) return null;
        cookie.domain = d;
        cookie.hostOnly = false;
        break;
      }
      case 'path':
        if (val.startsWith('/')) cookie.path = val;
        break;
      case 'max-age':
        if (/^-?\d+$/.test(val)) maxAge = Number(val);
        break;
      case 'expires': {
        const t = Date.parse(val);
        if (!Number.isNaN(t)) expires = t;
        break;
      }
      case 'secure':
        cookie.secure = true;
        break;
      case 'httponly':
        cookie.httpOnly = true;
        break;
      case 'samesite':
        if (val) cookie.sameSite = val;
        break;
    }
  }
  // Max-Age wins over Expires (§ 5.3 step 3).
  if (maxAge !== null) cookie.expires = maxAge <= 0 ? 0 : now + maxAge * 1000;
  else if (expires !== null) cookie.expires = expires;
  // Only secure origins may set Secure cookies (draft rfc6265bis § 5.4).
  if (cookie.secure && url.protocol !== 'https:' && !isLoopback(host)) return null;
  return cookie;
}

const isLoopback = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1';

const sameKey = (a: StoredCookie, b: StoredCookie) => a.name === b.name && a.domain === b.domain && a.path === b.path;

export const isExpired = (c: StoredCookie, now = Date.now()) => c.expires !== null && c.expires <= now;

/** Adds or replaces (keeping the original creation time) or, for an expired cookie, deletes. */
export function storeCookie(jar: readonly StoredCookie[], cookie: StoredCookie, now = Date.now()): StoredCookie[] {
  const existing = jar.find((c) => sameKey(c, cookie));
  const rest = jar.filter((c) => !sameKey(c, cookie) && !isExpired(c, now));
  if (isExpired(cookie, now)) return rest;
  const next = [...rest, existing ? { ...cookie, createdAt: existing.createdAt } : cookie];
  // Oldest first out when the jar is full.
  return next.length > MAX_COOKIES ? next.sort((a, b) => a.createdAt - b.createdAt).slice(next.length - MAX_COOKIES) : next;
}

/** Applies every Set-Cookie header of a response. */
export function storeResponseCookies(
  jar: readonly StoredCookie[],
  requestUrl: string,
  headers: ReadonlyArray<{ key: string; value: string }>,
  now = Date.now(),
): StoredCookie[] {
  let next = [...jar];
  for (const h of headers) {
    if (h.key.toLowerCase() !== 'set-cookie') continue;
    const cookie = parseSetCookie(h.value, requestUrl, now);
    if (cookie) next = storeCookie(next, cookie, now);
  }
  return next;
}

/** Cookies to send to `requestUrl`: longer paths first, then older first (§ 5.4). */
export function cookiesFor(jar: readonly StoredCookie[], requestUrl: string, now = Date.now()): StoredCookie[] {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return [];
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
  const host = hostOf(url);
  const secureOk = url.protocol === 'https:' || isLoopback(host);
  return jar
    .filter((c) => !isExpired(c, now))
    .filter((c) => (c.hostOnly ? host === c.domain : domainMatches(host, c.domain)))
    .filter((c) => pathMatches(url.pathname || '/', c.path))
    .filter((c) => !c.secure || secureOk)
    .sort((a, b) => b.path.length - a.path.length || a.createdAt - b.createdAt);
}

/**
 * Value for the Cookie header: jar cookies merged after any the request already sets by hand
 * (a hand-written cookie with the same name wins). Empty string when there is nothing to send.
 */
export function cookieHeader(jar: readonly StoredCookie[], requestUrl: string, existing = '', now = Date.now()): string {
  const manual = existing
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  const manualNames = new Set(manual.map((p) => p.split('=')[0].trim()));
  const fromJar = cookiesFor(jar, requestUrl, now)
    .filter((c) => !manualNames.has(c.name))
    .map((c) => `${c.name}=${c.value}`);
  return [...manual, ...fromJar].join('; ');
}

export function removeExpired(jar: readonly StoredCookie[], now = Date.now()): StoredCookie[] {
  return jar.filter((c) => !isExpired(c, now));
}

/** Validates persisted data (anything malformed is dropped). */
export function sanitizeCookies(raw: unknown, now = Date.now()): StoredCookie[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredCookie[] = [];
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue;
    const o = c as Record<string, unknown>;
    if (typeof o.name !== 'string' || typeof o.value !== 'string' || typeof o.domain !== 'string' || typeof o.path !== 'string' || !o.name || !o.domain) continue;
    const cookie: StoredCookie = {
      name: o.name,
      value: o.value,
      domain: o.domain.toLowerCase(),
      hostOnly: o.hostOnly !== false,
      path: o.path.startsWith('/') ? o.path : '/',
      expires: typeof o.expires === 'number' ? o.expires : null,
      secure: o.secure === true,
      httpOnly: o.httpOnly === true,
      ...(typeof o.sameSite === 'string' ? { sameSite: o.sameSite } : {}),
      createdAt: typeof o.createdAt === 'number' ? o.createdAt : now,
    };
    if (!isExpired(cookie, now)) out.push(cookie);
  }
  return out.slice(-MAX_COOKIES);
}
