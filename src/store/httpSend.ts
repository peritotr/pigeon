import { tlsFor } from '../lib/certificates';
import { sendWithCookies } from '../lib/cookieSend';
import { sendWithDigest } from '../lib/digestAuth';
import { http } from '../lib/platform';
import type { PreparedRequest } from '../lib/requestBuilder';
import type { HttpResponsePayload } from '../types/http';
import { appCookieJar } from './useCookieStore';
import { useSettingsStore } from './useSettingsStore';

export const payload = (requestId: string, p: PreparedRequest) => ({
  requestId,
  method: p.method,
  url: p.url,
  headers: Object.fromEntries(p.headers),
  body: p.body,
  multipart: p.multipart,
  timeoutMs: p.timeoutMs,
  followRedirects: p.followRedirects,
  verifySsl: p.verifySsl,
  tls: p.tls,
});

/**
 * Sends a prepared HTTP request through the platform adapter. With the cookie jar on (Settings),
 * cookies are added and stored, and redirects are followed here so cookies they set are kept.
 */
export async function sendPrepared(requestId: string, prepared: PreparedRequest): Promise<HttpResponsePayload> {
  const { settings } = useSettingsStore.getState();
  const send = (p: PreparedRequest) => sendWithDigest(p, (q) => http.send(payload(requestId, q)));
  if (!settings.useCookieJar) return send(prepared);
  const { response } = await sendWithCookies(prepared, {
    jar: appCookieJar,
    send,
    tlsFor: (url) => tlsFor(url, settings.certificates),
  });
  return response;
}
