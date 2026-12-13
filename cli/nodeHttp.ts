import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { basename } from 'node:path';
import zlib from 'node:zlib';
import type { PreparedRequest } from '../src/lib/requestBuilder';
import type { HttpResponsePayload, MultipartPart, TlsOptions } from '../src/types/http';

/** A request failure in the shape the runner reports (`code: message`). */
export class SendError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const MAX_REDIRECTS = 10;
const MAX_BODY_BYTES = 50 * 1024 * 1024;

/** Same rule as the desktop engine: these bodies are returned as text, the rest as base64. */
export function isTextContentType(contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (!ct || ct.startsWith('text/') || ct.includes('charset=')) return true;
  return ['json', 'xml', 'javascript', 'ecmascript', 'x-www-form-urlencoded', 'graphql', 'yaml', 'csv'].some((t) => ct.includes(`/${t}`) || ct.includes(`+${t}`));
}

async function multipartBody(parts: MultipartPart[]): Promise<{ body: Buffer; contentType: string }> {
  const boundary = `----pigeon-${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
  const chunks: Buffer[] = [];
  const quote = (s: string) => s.replace(/"/g, '%22').replace(/\r|\n/g, ' ');
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if (p.value !== undefined && p.fileName === undefined) {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${quote(p.name)}"\r\n\r\n${p.value}\r\n`));
      continue;
    }
    let data: Buffer;
    if (p.filePath) {
      try {
        data = await readFile(p.filePath);
      } catch (e) {
        throw new SendError('FILE_NOT_FOUND', `Cannot read form-data file ${p.filePath}: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else if (p.dataBase64 !== undefined) data = Buffer.from(p.dataBase64, 'base64');
    else throw new SendError('FILE_NOT_FOUND', `Form-data field "${p.name}" has no file selected`);
    const fileName = p.fileName || (p.filePath ? basename(p.filePath) : 'file');
    chunks.push(
      Buffer.from(`Content-Disposition: form-data; name="${quote(p.name)}"; filename="${quote(fileName)}"\r\nContent-Type: ${p.contentType || 'application/octet-stream'}\r\n\r\n`),
      data,
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

function decompress(buf: Buffer, encoding: string | undefined): Buffer {
  try {
    switch ((encoding ?? '').toLowerCase().trim()) {
      case 'gzip':
      case 'x-gzip':
        return zlib.gunzipSync(buf);
      case 'deflate':
        return zlib.inflateSync(buf);
      case 'br':
        return zlib.brotliDecompressSync(buf);
      default:
        return buf;
    }
  } catch {
    return buf;
  }
}

function networkCode(e: NodeJS.ErrnoException): string {
  const code = e.code ?? '';
  if (['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) return code;
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(code)) return 'TLS_ERROR';
  return code || 'NETWORK_ERROR';
}

interface Hop {
  status: number;
  statusText: string;
  headers: http.IncomingHttpHeaders;
  rawHeaders: string[];
  body: Buffer;
  location?: string;
}

interface TlsMaterial {
  ca?: Array<string | Buffer>;
  cert?: Buffer;
  key?: Buffer;
}

async function readPem(path: string, what: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (e) {
    throw new SendError('TLS_CONFIG', `${what} ${path}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
  }
}

/** Custom CAs are added to Node's built-in roots (an explicit `ca` would replace them). */
async function tlsMaterial(opts: TlsOptions | undefined): Promise<TlsMaterial> {
  if (!opts) return {};
  const out: TlsMaterial = {};
  if (opts.caFiles.length) out.ca = [...tls.rootCertificates, ...(await Promise.all(opts.caFiles.map((f) => readPem(f, 'CA certificate'))))];
  if (opts.clientCert) {
    out.cert = await readPem(opts.clientCert.certFile, 'Client certificate');
    out.key = opts.clientCert.keyFile === opts.clientCert.certFile ? out.cert : await readPem(opts.clientCert.keyFile, 'Client key');
  }
  return out;
}

function once(url: URL, method: string, headers: Array<[string, string]>, body: Buffer | null, insecure: boolean, signal: AbortSignal, material: TlsMaterial = {}): Promise<Hop> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : url.protocol === 'http:' ? http : null;
    if (!mod) return reject(new SendError('INVALID_URL', `Unsupported protocol ${url.protocol}`));
    const outHeaders: Record<string, string | string[]> = {};
    for (const [k, v] of headers) {
      const prev = outHeaders[k];
      outHeaders[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
    }
    if (body && !headers.some(([k]) => k.toLowerCase() === 'content-length')) outHeaders['Content-Length'] = String(body.length);
    const req = mod.request(url, { method, headers: outHeaders, signal, ...(url.protocol === 'https:' ? { rejectUnauthorized: !insecure, ...material } : {}) }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          req.destroy(new SendError('RESPONSE_TOO_LARGE', `Response is larger than ${MAX_BODY_BYTES / 1024 / 1024} MB`));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? '',
          headers: res.headers,
          rawHeaders: res.rawHeaders,
          body: decompress(Buffer.concat(chunks), res.headers['content-encoding']),
          location: res.headers.location,
        }),
      );
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** Sends a prepared request with Node's http/https (redirects, timeout, TLS verification, multipart). */
export async function sendNode(p: PreparedRequest): Promise<HttpResponsePayload> {
  let url: URL;
  try {
    url = new URL(p.url);
  } catch {
    throw new SendError('INVALID_URL', `Invalid URL: ${p.url}`);
  }
  let headers = [...p.headers];
  let body: Buffer | null = p.body === null ? null : Buffer.from(p.body, 'utf8');
  if (p.multipart) {
    const mp = await multipartBody(p.multipart);
    body = mp.body;
    headers = [...headers.filter(([k]) => k.toLowerCase() !== 'content-type'), ['Content-Type', mp.contentType]];
  }
  let method: string = p.method;
  const material = await tlsMaterial(p.tls);
  const started = performance.now();
  const signal = AbortSignal.timeout(p.timeoutMs);
  try {
    for (let hop = 0; ; hop++) {
      // Client certificates only go to the original origin, not to redirect targets elsewhere.
      const res = await once(url, method, headers, body, !p.verifySsl, signal, url.origin === new URL(p.url).origin ? material : { ca: material.ca });
      const redirect = res.status >= 300 && res.status < 400 && res.location;
      if (!p.followRedirects || !redirect || hop >= MAX_REDIRECTS) {
        const contentType = String(res.headers['content-type'] ?? '');
        const text = isTextContentType(contentType);
        const pairs: Array<{ key: string; value: string }> = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) pairs.push({ key: res.rawHeaders[i], value: res.rawHeaders[i + 1] });
        return {
          status: res.status,
          statusText: res.statusText,
          timeMs: Math.round(performance.now() - started),
          sizeBytes: res.body.length,
          headers: pairs,
          body: text ? res.body.toString('utf8') : res.body.toString('base64'),
          contentType,
          isBase64: !text,
        };
      }
      const next = new URL(res.location as string, url);
      // 303 (and 301/302 after POST, like browsers) continue as GET without a body.
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = null;
        headers = headers.filter(([k]) => !['content-type', 'content-length'].includes(k.toLowerCase()));
      }
      if (next.origin !== url.origin) headers = headers.filter(([k]) => !['authorization', 'cookie'].includes(k.toLowerCase()));
      url = next;
    }
  } catch (e) {
    if (e instanceof SendError) throw e;
    const err = e as NodeJS.ErrnoException;
    if (err.name === 'TimeoutError' || err.name === 'AbortError' || err.code === 'ABORT_ERR') throw new SendError('TIMEOUT', `No response within ${p.timeoutMs} ms`);
    throw new SendError(networkCode(err), err.message);
  }
}
