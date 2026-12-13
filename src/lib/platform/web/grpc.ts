import { HttpAdapterError, type HttpErrorCode, type HttpErrorKind } from '../../../types/http';
import { SseParser } from '../../sse';
import type { GrpcAdapter, GrpcCallResult, GrpcServiceInfo, GrpcStreamEvent } from '../types';
import { getProxyEndpoint, proxyAuthHeaders } from './http';

/** `/api/proxy` → `/api/grpc/<op>` (same server, same token). */
function grpcEndpoint(op: string): string {
  const base = getProxyEndpoint().replace(/\/+$/, '');
  return `${base.replace(/\/proxy$/, '')}/grpc/${op}`;
}

const controllers = new Map<string, AbortController>();

async function post<T>(op: string, body: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(grpcEndpoint(op), { method: 'POST', headers: proxyAuthHeaders(), body: JSON.stringify(body), signal });
  } catch (e) {
    if (signal?.aborted) throw new HttpAdapterError('Request cancelled', 'cancelled');
    throw new HttpAdapterError(`Cannot reach the proxy: ${e instanceof Error ? e.message : String(e)}`, 'network', 'PROXY_UNREACHABLE');
  }
  const data = (await res.json().catch(() => ({}))) as unknown;
  if (!res.ok) {
    const err = (data ?? {}) as { kind?: HttpErrorKind; code?: HttpErrorCode; message?: string };
    throw new HttpAdapterError(err.message ?? `Proxy error ${res.status}`, err.kind ?? 'internal', err.code);
  }
  return data as T;
}

/** The proxy talks gRPC (HTTP/2) for the browser, which cannot. Responses arrive when the call ends. */
export const webGrpcAdapter: GrpcAdapter = {
  supported: true,
  describe: (target) => post<{ services: GrpcServiceInfo[] }>('describe', target).then((r) => r.services),
  async invoke(call, onMessage) {
    const ctrl = new AbortController();
    controllers.set(call.requestId, ctrl);
    try {
      const result = await post<GrpcCallResult>('invoke', call, ctrl.signal);
      result.responses.forEach((m) => onMessage?.(m));
      return result;
    } finally {
      controllers.delete(call.requestId);
    }
  },
  async cancel(requestId) {
    controllers.get(requestId)?.abort();
  },
  async openStream(call, onEvent) {
    const ctrl = new AbortController();
    controllers.set(call.requestId, ctrl);
    try {
      let res: Response;
      try {
        res = await fetch(grpcEndpoint('stream/open'), { method: 'POST', headers: proxyAuthHeaders(), body: JSON.stringify(call), signal: ctrl.signal });
      } catch (e) {
        if (ctrl.signal.aborted) throw new HttpAdapterError('Request cancelled', 'cancelled');
        throw new HttpAdapterError(`Cannot reach the proxy: ${e instanceof Error ? e.message : String(e)}`, 'network', 'PROXY_UNREACHABLE');
      }
      if (!res.ok || !res.body) {
        const err = ((await res.json().catch(() => ({}))) ?? {}) as { kind?: HttpErrorKind; code?: HttpErrorCode; message?: string };
        throw new HttpAdapterError(err.message ?? `Proxy error ${res.status}`, err.kind ?? 'internal', err.code);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = new SseParser();
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch {
          if (ctrl.signal.aborted) throw new HttpAdapterError('Request cancelled', 'cancelled');
          throw new HttpAdapterError('The stream was interrupted', 'network');
        }
        if (chunk.done) break;
        for (const ev of parser.push(decoder.decode(chunk.value, { stream: true }))) {
          try {
            onEvent(JSON.parse(ev.data) as GrpcStreamEvent);
          } catch {
            /* ignore malformed events */
          }
        }
      }
    } finally {
      controllers.delete(call.requestId);
    }
  },
  async streamSend(requestId, message) {
    await post('stream/send', { requestId, message });
  },
  async streamEnd(requestId) {
    await post('stream/end', { requestId }).catch(() => undefined);
  },
};
