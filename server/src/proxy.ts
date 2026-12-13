import { STATUS_CODES } from 'node:http';
import { Router, type Request, type Response } from 'express';
import { Agent, FormData, fetch as undiciFetch } from 'undici';
import { assertUrlAllowed, BlockedAddressError, guardedLookup } from './security.js';
import type { ErrorCode, ErrorKind, ErrorPayload, HttpMethod, HttpRequestPayload, HttpResponsePayload, MultipartPart } from './types.js';

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_USER_AGENT = 'pigeon/0.1.2';
// Hop-by-hop / computed headers fetch must set itself.
const STRIPPED_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'keep-alive', 'upgrade']);

export interface ProxyOptions {
  /** Refuse private / loopback / link-local targets (checked at DNS lookup and on every redirect). */
  blockPrivate?: boolean;
}

/** Connection pools: verifying (default) and "Verify SSL certificates" turned off, optionally address-guarded. */
function agentsFor(blockPrivate: boolean) {
  const connect = blockPrivate ? { lookup: guardedLookup } : {};
  return {
    secure: new Agent({ connect }),
    insecure: new Agent({ connect: { ...connect, rejectUnauthorized: false } }),
  };
}

const MAX_REDIRECTS = 10;

/** requestId -> controller of the in-flight upstream request. */
const active = new Map<string, AbortController>();

const DEFAULT_CODE: Record<ErrorKind, ErrorCode> = {
  cancelled: 'CANCELLED',
  timeout: 'TIMEOUT',
  network: 'NETWORK_ERROR',
  invalid_request: 'INVALID_REQUEST',
  internal: 'INTERNAL',
};

export class ProxyError extends Error {
  constructor(
    public kind: ErrorKind,
    message: string,
    public code: ErrorCode = DEFAULT_CODE[kind],
  ) {
    super(message);
  }
}

const HTTP_STATUS_FOR: Record<ErrorKind, number> = {
  cancelled: 499,
  timeout: 504,
  network: 502,
  invalid_request: 400,
  internal: 500,
};

function sendError(res: Response, kind: ErrorKind, message: string, code: ErrorCode = DEFAULT_CODE[kind]) {
  if (res.headersSent || res.destroyed) return;
  const body: ErrorPayload = { kind, code, message };
  res.status(HTTP_STATUS_FOR[kind]).json(body);
}

export function validatePayload(raw: unknown): HttpRequestPayload {
  if (!raw || typeof raw !== 'object') throw new ProxyError('invalid_request', 'Invalid request body');
  const p = raw as Partial<HttpRequestPayload>;
  if (typeof p.requestId !== 'string' || p.requestId === '') throw new ProxyError('invalid_request', 'requestId is required');
  if (!p.method || !METHODS.includes(p.method)) throw new ProxyError('invalid_request', `Unsupported method: ${String(p.method)}`);
  if (typeof p.url !== 'string') throw new ProxyError('invalid_request', 'url is required');
  let parsed: URL;
  try {
    parsed = new URL(p.url);
  } catch {
    throw new ProxyError('invalid_request', `Invalid URL: ${p.url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProxyError('invalid_request', `Unsupported protocol: ${parsed.protocol}`);
  }
  const headers: Record<string, string> = {};
  if (p.headers && typeof p.headers === 'object') {
    for (const [k, v] of Object.entries(p.headers)) {
      if (typeof v === 'string') headers[k] = v;
    }
  }
  let multipart: MultipartPart[] | undefined;
  if (Array.isArray(p.multipart)) {
    multipart = p.multipart.map((part, i) => {
      if (!part || typeof part.name !== 'string') throw new ProxyError('invalid_request', `Invalid multipart part #${i + 1}`);
      if (part.filePath) throw new ProxyError('invalid_request', `File "${part.fileName ?? part.filePath}" was attached from a desktop path; re-attach it in the browser`);
      return part;
    });
  }
  return {
    requestId: p.requestId,
    method: p.method,
    url: parsed.toString(),
    headers,
    body: typeof p.body === 'string' ? p.body : null,
    ...(multipart ? { multipart } : {}),
    timeoutMs: typeof p.timeoutMs === 'number' && p.timeoutMs > 0 ? p.timeoutMs : DEFAULT_TIMEOUT_MS,
    verifySsl: p.verifySsl !== false,
    followRedirects: p.followRedirects !== false,
  };
}

export function isTextContentType(contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct === '') return true;
  return (
    ct.startsWith('text/') ||
    /[/+](json|xml|javascript|ecmascript|x-www-form-urlencoded|graphql|yaml|csv)\b/.test(ct) ||
    ct.includes('charset=')
  );
}

export function encodeBody(bytes: Uint8Array, contentType: string): { body: string; isBase64: boolean } {
  if (isTextContentType(contentType)) {
    try {
      return { body: new TextDecoder('utf-8', { fatal: true }).decode(bytes), isBase64: false };
    } catch {
      // fall through to base64 when the "text" isn't valid UTF-8
    }
  }
  return { body: Buffer.from(bytes).toString('base64'), isBase64: true };
}

function collectHeaders(headers: Headers): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = [];
  headers.forEach((value, key) => {
    if (key !== 'set-cookie') out.push({ key, value });
  });
  for (const cookie of headers.getSetCookie()) out.push({ key: 'set-cookie', value: cookie });
  return out;
}

const SELF_SIGNED = new Set(['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']);

/** Maps undici/Node network failures to the shared error codes. */
export function classifyFetchError(e: unknown): ProxyError {
  type Cause = { code?: string; message?: string; errors?: Array<{ message?: string }> };
  if (e instanceof BlockedAddressError) return new ProxyError('invalid_request', e.message, 'BLOCKED_ADDRESS');
  const cause = e instanceof Error ? (e as Error & { cause?: Cause }).cause : undefined;
  if (cause instanceof BlockedAddressError) return new ProxyError('invalid_request', cause.message, 'BLOCKED_ADDRESS');
  const sysCode = cause?.code ?? '';
  // Happy-eyeballs failures are AggregateErrors with an empty message; use the first attempt's.
  const detail =
    cause?.message || cause?.errors?.find((x) => x.message)?.message || (e instanceof Error ? e.message : String(e));
  if (sysCode === 'ECONNREFUSED') return new ProxyError('network', detail, 'ECONNREFUSED');
  if (sysCode === 'ENOTFOUND' || sysCode === 'EAI_AGAIN') return new ProxyError('network', detail, 'ENOTFOUND');
  if (SELF_SIGNED.has(sysCode)) return new ProxyError('network', `${sysCode}: ${detail}`, 'SELF_SIGNED_CERT');
  if (sysCode.startsWith('CERT_') || sysCode.startsWith('ERR_TLS_CERT')) {
    return new ProxyError('network', `${sysCode}: ${detail}`, 'CERT_INVALID');
  }
  return new ProxyError('network', sysCode ? `${sysCode}: ${detail}` : detail, 'NETWORK_ERROR');
}

/** Opens the upstream request (headers received). `timeoutMs` covers only the time to the response head. */
async function openUpstream(payload: HttpRequestPayload, controller: AbortController, agents: ReturnType<typeof agentsFor>, blockPrivate: boolean) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(payload.headers)) {
    if (!STRIPPED_HEADERS.has(k.toLowerCase())) {
      try {
        headers.append(k, v);
      } catch {
        throw new ProxyError('invalid_request', `Invalid header: ${k}`);
      }
    }
  }
  // Same default as the desktop engine (reqwest); a user-set User-Agent wins.
  if (!headers.has('user-agent')) headers.set('user-agent', DEFAULT_USER_AGENT);
  const canHaveBody = payload.method !== 'GET' && payload.method !== 'HEAD';
  let requestBody: string | FormData | undefined = canHaveBody && payload.body !== null ? payload.body : undefined;
  if (canHaveBody && payload.multipart) {
    const form = new FormData();
    for (const part of payload.multipart) {
      if (part.dataBase64 !== undefined) {
        const bytes = Buffer.from(part.dataBase64, 'base64');
        form.append(part.name, new Blob([bytes], { type: part.contentType || 'application/octet-stream' }), part.fileName || 'file');
      } else {
        form.append(part.name, part.value ?? '');
      }
    }
    requestBody = form;
    headers.delete('content-type'); // fetch sets multipart/form-data with the boundary
  }

  const timeoutMs = payload.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  const signal = AbortSignal.any([controller.signal, timeout.signal]);
  const fail = (e: unknown): never => {
    clearTimeout(timer);
    if (e instanceof ProxyError) throw e;
    if (controller.signal.aborted) throw new ProxyError('cancelled', 'Request cancelled');
    if (timeout.signal.aborted) throw new ProxyError('timeout', `No response was received within ${timeoutMs} ms`);
    throw classifyFetchError(e);
  };

  const started = performance.now();
  try {
    const dispatcher = payload.verifySsl === false ? agents.insecure : agents.secure;
    // With the address guard on, redirects are followed here so every hop is checked.
    const manual = blockPrivate || !payload.followRedirects;
    let url = payload.url;
    let method: string = payload.method;
    let outBody = requestBody;
    let upstream;
    for (let hop = 0; ; hop++) {
      if (blockPrivate) assertUrlAllowed(url);
      upstream = await undiciFetch(url, { method, headers, body: outBody, redirect: manual ? 'manual' : 'follow', signal, dispatcher });
      const location = upstream.headers.get('location');
      if (!blockPrivate || !payload.followRedirects || !location || upstream.status < 300 || upstream.status > 399) break;
      if (hop >= MAX_REDIRECTS) throw new ProxyError('network', `Too many redirects (>${MAX_REDIRECTS})`);
      await upstream.body?.cancel();
      url = new URL(location, url).toString();
      if (upstream.status === 303 || ((upstream.status === 301 || upstream.status === 302) && method !== 'GET' && method !== 'HEAD')) {
        method = 'GET';
        outBody = undefined;
        headers.delete('content-type');
      }
    }
    return { upstream, started, timer, timeout, fail };
  } catch (e) {
    return fail(e);
  }
}

export async function executeRequest(
  payload: HttpRequestPayload,
  controller: AbortController,
  agents = defaultAgents,
  blockPrivate = false,
): Promise<HttpResponsePayload> {
  const { upstream, started, timer, fail } = await openUpstream(payload, controller, agents, blockPrivate);
  try {
    // For regular requests the timeout also covers reading the body.
    const bytes = new Uint8Array(await upstream.arrayBuffer());
    clearTimeout(timer);
    const timeMs = Math.round(performance.now() - started);
    const contentType = upstream.headers.get('content-type') ?? '';
    const { body, isBase64 } = encodeBody(bytes, contentType);
    return {
      status: upstream.status,
      statusText: upstream.statusText || STATUS_CODES[upstream.status] || '',
      timeMs,
      sizeBytes: Buffer.byteLength(bytes),
      headers: collectHeaders(upstream.headers),
      body,
      contentType,
      isBase64,
    };
  } catch (e) {
    return fail(e);
  }
}

/**
 * Streams the upstream response as NDJSON lines: {type:'head'}, {type:'chunk', text} …, then
 * {type:'end'} or {type:'error'}. The timeout only applies until the head arrives.
 */
async function streamRequest(payload: HttpRequestPayload, controller: AbortController, res: Response, agents: ReturnType<typeof agentsFor>, blockPrivate: boolean) {
  const { upstream, started, timer } = await openUpstream(payload, controller, agents, blockPrivate);
  clearTimeout(timer);
  res.status(200).setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const write = (obj: unknown) => res.write(`${JSON.stringify(obj)}\n`);
  write({
    type: 'head',
    status: upstream.status,
    statusText: upstream.statusText || STATUS_CODES[upstream.status] || '',
    headers: collectHeaders(upstream.headers),
    contentType: upstream.headers.get('content-type') ?? '',
  });
  let size = 0;
  const decoder = new TextDecoder();
  try {
    for await (const chunk of upstream.body ?? []) {
      const bytes = chunk as Uint8Array;
      size += bytes.byteLength;
      const text = decoder.decode(bytes, { stream: true });
      if (text) write({ type: 'chunk', text });
    }
    const tail = decoder.decode();
    if (tail) write({ type: 'chunk', text: tail });
    write({ type: 'end', timeMs: Math.round(performance.now() - started), sizeBytes: size });
  } catch (e) {
    if (!controller.signal.aborted) {
      const err = e instanceof ProxyError ? e : classifyFetchError(e);
      write({ type: 'error', kind: err.kind, code: err.code, message: err.message });
    }
  }
  res.end();
}

const defaultAgents = agentsFor(false);

/** POST /proxy and /proxy/cancel. */
export function createProxyRouter(opts: ProxyOptions = {}) {
  const blockPrivate = opts.blockPrivate === true;
  const agents = blockPrivate ? agentsFor(true) : defaultAgents;
  const proxyRouter = Router();

proxyRouter.post('/proxy', async (req: Request, res: Response) => {
  let payload: HttpRequestPayload;
  try {
    payload = validatePayload(req.body);
  } catch (e) {
    return sendError(res, 'invalid_request', e instanceof Error ? e.message : String(e));
  }

  const controller = new AbortController();
  active.get(payload.requestId)?.abort();
  active.set(payload.requestId, controller);
  // Client went away (tab closed, fetch aborted) before we answered -> abort upstream.
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });

  try {
    const result = await executeRequest(payload, controller, agents, blockPrivate);
    if (!res.destroyed) res.json(result);
  } catch (e) {
    if (e instanceof ProxyError) sendError(res, e.kind, e.message, e.code);
    else sendError(res, 'internal', e instanceof Error ? e.message : String(e));
  } finally {
    if (active.get(payload.requestId) === controller) active.delete(payload.requestId);
  }
});

proxyRouter.post('/proxy/stream', async (req: Request, res: Response) => {
  let payload: HttpRequestPayload;
  try {
    payload = validatePayload(req.body);
  } catch (e) {
    return sendError(res, 'invalid_request', e instanceof Error ? e.message : String(e));
  }
  const controller = new AbortController();
  active.get(payload.requestId)?.abort();
  active.set(payload.requestId, controller);
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });
  try {
    await streamRequest(payload, controller, res, agents, blockPrivate);
  } catch (e) {
    if (e instanceof ProxyError) sendError(res, e.kind, e.message, e.code);
    else sendError(res, 'internal', e instanceof Error ? e.message : String(e));
  } finally {
    if (active.get(payload.requestId) === controller) active.delete(payload.requestId);
  }
});

proxyRouter.post('/proxy/cancel', (req: Request, res: Response) => {
  const requestId = (req.body as { requestId?: unknown } | undefined)?.requestId;
  if (typeof requestId !== 'string') return sendError(res, 'invalid_request', 'requestId is required');
  const controller = active.get(requestId);
  controller?.abort();
  res.json({ cancelled: Boolean(controller) });
});

  return proxyRouter;
}
