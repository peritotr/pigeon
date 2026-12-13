import type { HttpAdapter } from '../types';
import { HttpAdapterError, type HttpErrorCode, type HttpErrorKind, type HttpResponsePayload, type StreamEvent } from '../../../types/http';

const DEFAULT_ENDPOINT = `${(import.meta.env.VITE_PROXY_URL as string | undefined) ?? ''}/api/proxy`;
let proxyEndpoint = DEFAULT_ENDPOINT;

/** Proxy endpoint (absolute URL or path); `/cancel` is appended for cancellation. */
export function setProxyEndpoint(url: string): void {
  proxyEndpoint = url.trim().replace(/\/+$/, '') || DEFAULT_ENDPOINT;
}

export function getProxyEndpoint(): string {
  return proxyEndpoint;
}

let proxyToken = '';

export function setProxyToken(token: string): void {
  proxyToken = token;
}

/** Headers for calls to the proxy server (JSON + optional X-Proxy-Token). */
export function proxyAuthHeaders(): Record<string, string> {
  return proxyHeaders();
}

function proxyHeaders(): Record<string, string> {
  return { 'Content-Type': 'application/json', ...(proxyToken ? { 'X-Proxy-Token': proxyToken } : {}) };
}

const controllers = new Map<string, AbortController>();
const cancelled = new Set<string>();

interface ProxyError {
  kind?: HttpErrorKind;
  code?: HttpErrorCode;
  message?: string;
}

function proxyUnreachable(detail: string): HttpAdapterError {
  return new HttpAdapterError(detail, 'network', 'PROXY_UNREACHABLE');
}

export const webHttpAdapter: HttpAdapter = {
  async send(payload) {
    const controller = new AbortController();
    controllers.set(payload.requestId, controller);
    try {
      const res = await fetch(proxyEndpoint, {
        method: 'POST',
        headers: proxyHeaders(),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const isJson = (res.headers.get('content-type') ?? '').includes('application/json');
      const data: unknown = isJson ? await res.json().catch(() => null) : null;
      if (res.ok && data) return data as HttpResponsePayload;
      const err = data as ProxyError | null;
      if (!err?.kind) {
        // Not our proxy talking (e.g. the dev server's own 502/504 when the proxy is down).
        throw proxyUnreachable(`Proxy responded with HTTP ${res.status} ${res.statusText}`.trim());
      }
      throw new HttpAdapterError(err.message ?? `Proxy error (${res.status})`, err.kind, err.code);
    } catch (e) {
      if (e instanceof HttpAdapterError) throw e;
      if (cancelled.has(payload.requestId) || (e instanceof DOMException && e.name === 'AbortError')) {
        throw new HttpAdapterError('Request cancelled', 'cancelled');
      }
      throw proxyUnreachable(e instanceof Error ? e.message : String(e));
    } finally {
      controllers.delete(payload.requestId);
      cancelled.delete(payload.requestId);
    }
  },
  async stream(payload, onEvent) {
    const controller = new AbortController();
    controllers.set(payload.requestId, controller);
    try {
      const res = await fetch(`${proxyEndpoint}/stream`, {
        method: 'POST',
        headers: proxyHeaders(),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const ct = res.headers.get('content-type') ?? '';
      if (!res.ok || !ct.includes('ndjson') || !res.body) {
        const err = (ct.includes('application/json') ? await res.json().catch(() => null) : null) as ProxyError | null;
        if (!err?.kind) throw proxyUnreachable(`Proxy responded with HTTP ${res.status} ${res.statusText}`.trim());
        throw new HttpAdapterError(err.message ?? `Proxy error (${res.status})`, err.kind, err.code);
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (!line.trim()) continue;
          const msg = JSON.parse(line) as StreamEvent | ({ type: 'error' } & ProxyError);
          if (msg.type === 'error') throw new HttpAdapterError(msg.message ?? 'Stream failed', msg.kind ?? 'network', msg.code);
          onEvent(msg);
        }
      }
    } catch (e) {
      if (e instanceof HttpAdapterError) throw e;
      if (cancelled.has(payload.requestId) || (e instanceof DOMException && e.name === 'AbortError')) {
        throw new HttpAdapterError('Request cancelled', 'cancelled');
      }
      throw proxyUnreachable(e instanceof Error ? e.message : String(e));
    } finally {
      controllers.delete(payload.requestId);
      cancelled.delete(payload.requestId);
    }
  },
  async cancel(requestId) {
    cancelled.add(requestId);
    // Tell the proxy first so the upstream request is aborted, then drop our own connection.
    await fetch(`${proxyEndpoint}/cancel`, {
      method: 'POST',
      headers: proxyHeaders(),
      body: JSON.stringify({ requestId }),
    }).catch(() => undefined);
    controllers.get(requestId)?.abort();
  },
};
