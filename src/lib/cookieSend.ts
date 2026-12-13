import { HttpAdapterError, type HttpResponsePayload, type TlsOptions } from '../types/http';
import { cookieHeader, storeResponseCookies, type StoredCookie } from './cookieJar';
import type { PreparedRequest } from './requestBuilder';

export const MAX_REDIRECTS = 10;

export interface CookieJarAccess {
  get(): readonly StoredCookie[];
  set(cookies: StoredCookie[]): void;
}

export interface CookieSendOptions {
  jar: CookieJarAccess;
  /** Sends one request without following redirects. */
  send(request: PreparedRequest): Promise<HttpResponsePayload>;
  /** TLS settings for a redirect target on another host (desktop certificates). */
  tlsFor?: (url: string) => TlsOptions | undefined;
}

export interface CookieSendResult {
  response: HttpResponsePayload;
  /** URL that produced the final response (differs from the request URL after redirects). */
  finalUrl: string;
  redirects: number;
}

const header = (headers: Array<[string, string]>, name: string) => headers.find(([k]) => k.toLowerCase() === name)?.[1];
const without = (headers: Array<[string, string]>, ...names: string[]) => headers.filter(([k]) => !names.includes(k.toLowerCase()));

/** 303, and 301/302 after a POST, turn into a GET without a body (what browsers and curl do). */
function redirectMethod(status: number, method: PreparedRequest['method']): { method: PreparedRequest['method']; dropBody: boolean } {
  if (status === 303 && method !== 'HEAD') return { method: 'GET', dropBody: true };
  if ((status === 301 || status === 302) && method === 'POST') return { method: 'GET', dropBody: true };
  return { method, dropBody: false };
}

/**
 * Sends with the cookie jar: adds the Cookie header, stores Set-Cookie from every response and,
 * when the request follows redirects, follows them here so cookies set by a redirect (a typical
 * login) are kept and sent to the next hop. Authorization is dropped when a redirect leaves the
 * origin, like browsers and curl do.
 */
export async function sendWithCookies(request: PreparedRequest, opts: CookieSendOptions): Promise<CookieSendResult> {
  const manualCookie = header(request.headers, 'cookie') ?? '';
  let current: PreparedRequest = request;
  let elapsed = 0;
  for (let hop = 0; ; hop++) {
    const cookie = cookieHeader(opts.jar.get(), current.url, hop === 0 ? manualCookie : '');
    const outgoing: PreparedRequest = {
      ...current,
      followRedirects: false,
      headers: cookie ? [...without(current.headers, 'cookie'), ['Cookie', cookie]] : without(current.headers, 'cookie'),
    };
    const res = await opts.send(outgoing);
    elapsed += res.timeMs;
    opts.jar.set(storeResponseCookies(opts.jar.get(), current.url, res.headers));

    const location = res.headers.find((h) => h.key.toLowerCase() === 'location')?.value;
    const isRedirect = res.status >= 300 && res.status < 400 && res.status !== 304 && !!location;
    if (!request.followRedirects || !isRedirect) return { response: { ...res, timeMs: elapsed }, finalUrl: current.url, redirects: hop };
    if (hop >= MAX_REDIRECTS) {
      throw new HttpAdapterError(`Too many redirects (>${MAX_REDIRECTS})`, 'network');
    }
    let next: URL;
    try {
      next = new URL(location, current.url);
    } catch {
      return { response: { ...res, timeMs: elapsed }, finalUrl: current.url, redirects: hop };
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') return { response: { ...res, timeMs: elapsed }, finalUrl: current.url, redirects: hop };
    const sameOrigin = next.origin === new URL(current.url).origin;
    const { method, dropBody } = redirectMethod(res.status, current.method);
    let headers = current.headers;
    if (!sameOrigin) headers = without(headers, 'authorization');
    if (dropBody) headers = without(headers, 'content-type', 'content-length');
    current = {
      ...current,
      url: next.href,
      method,
      headers,
      body: dropBody ? null : current.body,
      multipart: dropBody ? undefined : current.multipart,
      tls: sameOrigin || !opts.tlsFor ? current.tls : opts.tlsFor(next.href),
      // Digest credentials only go to the origin they were meant for.
      digest: sameOrigin ? current.digest : undefined,
    };
  }
}
