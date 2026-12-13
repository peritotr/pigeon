/**
 * gRPC-Web (text mode, `application/grpc-web-text`): gRPC over plain HTTP/1.1, as served by Envoy,
 * grpcwebproxy or servers with gRPC-Web support. Requests go through the normal HTTP path (so
 * cookies, certificates and the web proxy apply); messages are encoded here with protobufjs.
 * Only unary and server-streaming methods exist in gRPC-Web, and there is no reflection, so the
 * schema comes from .proto sources.
 */
import type protobufTypes from 'protobufjs';
import type { HttpResponsePayload } from '../types/http';
import type { GrpcConfig } from '../types/workspace';
import { GRPC_CODES, GrpcMessageError } from './grpcModel';
import { bytesText, fromBase64, textBytes, toBase64 } from './hash';
import type { GrpcCallResult, GrpcServiceInfo } from './platform/types';
import type { PreparedRequest } from './requestBuilder';

type Protobuf = typeof protobufTypes;
let lib: Promise<Protobuf> | null = null;
/** Loaded on first use (keeps protobufjs out of the main bundle). */
function protobuf(): Promise<Protobuf> {
  lib ??= import('protobufjs').then((m) => ((m as unknown as { default?: Protobuf }).default ?? (m as unknown as Protobuf)));
  return lib;
}

export interface ProtoSource {
  name: string;
  content: string;
}

const TO_OBJECT = { longs: String, enums: String, bytes: String, defaults: true, arrays: true, objects: true, json: true };

/** Parses .proto sources (imports between them are resolved by file name; google/protobuf/* is built in). */
export async function rootFromSources(sources: ProtoSource[]): Promise<protobufTypes.Root> {
  if (!sources.length) throw new GrpcMessageError('gRPC-Web needs the .proto files of the service (Import .proto…)');
  const pb = await protobuf();
  const root = new pb.Root();
  const byName = new Map(sources.map((s) => [s.name.split(/[\\/]/).pop() as string, s.content]));
  const seen = new Set<string>();
  const load = (name: string, content: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const parsed = pb.parse(content, root, { keepCase: false });
    for (const imp of [...(parsed.imports ?? []), ...(parsed.weakImports ?? [])]) {
      const base = imp.split('/').pop() as string;
      if (imp.startsWith('google/protobuf/')) {
        const common = (pb.common as unknown as { get(n: string): { nested: Record<string, protobufTypes.AnyNestedObject> } | null }).get(imp);
        if (common) root.addJSON(common.nested);
        continue;
      }
      const src = byName.get(base);
      if (src === undefined) throw new GrpcMessageError(`${name} imports ${imp}, which was not imported; add that .proto file too`);
      load(base, src);
    }
  };
  try {
    for (const s of sources) load(s.name.split(/[\\/]/).pop() as string, s.content);
    root.resolveAll();
  } catch (e) {
    if (e instanceof GrpcMessageError) throw e;
    throw new GrpcMessageError(`Cannot read the .proto files: ${e instanceof Error ? e.message : String(e)}`);
  }
  return root;
}

const fullName = (o: { fullName: string }) => o.fullName.replace(/^\./, '');

function allServices(pb: Protobuf, root: protobufTypes.Root): protobufTypes.Service[] {
  const out: protobufTypes.Service[] = [];
  const walk = (ns: protobufTypes.NamespaceBase) => {
    for (const o of ns.nestedArray) {
      if (o instanceof pb.Service) out.push(o);
      if (o instanceof pb.Namespace || o instanceof pb.Type || o instanceof pb.Service) walk(o as protobufTypes.NamespaceBase);
    }
  };
  walk(root);
  return out;
}

function template(pb: Protobuf, type: protobufTypes.Type, depth = 0): Record<string, unknown> {
  const obj = type.toObject(type.create({}), TO_OBJECT) as Record<string, unknown>;
  for (const f of type.fieldsArray) {
    f.resolve();
    if (f.resolvedType instanceof pb.Type && !f.repeated && !f.map && depth < 3 && !fullName(f.resolvedType).startsWith('google.protobuf.')) obj[f.name] = template(pb, f.resolvedType, depth + 1);
  }
  return obj;
}

/** Same shape as server reflection gives (so the UI does not care where the schema came from). */
export async function describeSources(sources: ProtoSource[]): Promise<GrpcServiceInfo[]> {
  const pb = await protobuf();
  const root = await rootFromSources(sources);
  return allServices(pb, root)
    .map((s) => ({
      name: fullName(s),
      methods: s.methodsArray.map((m) => {
        m.resolve();
        return {
          name: m.name,
          inputType: fullName(m.resolvedRequestType as protobufTypes.Type),
          outputType: fullName(m.resolvedResponseType as protobufTypes.Type),
          clientStreaming: !!m.requestStream,
          serverStreaming: !!m.responseStream,
          template: JSON.stringify(template(pb, m.resolvedRequestType as protobufTypes.Type), null, 2),
        };
      }),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Message codec for gRPC-Web: protobufjs (web, CLI) or the Rust engine (desktop, whose CSP forbids eval). */
export interface GrpcWebCodec {
  describe(cfg: GrpcConfig): Promise<GrpcServiceInfo[]>;
  /** JSON → protobuf bytes and the request path (`/pkg.Service/Method`). */
  encode(cfg: GrpcConfig, json: string): Promise<{ path: string; bytes: Uint8Array }>;
  decode(cfg: GrpcConfig, payloads: Uint8Array[]): Promise<string[]>;
}

async function findMethod(root: protobufTypes.Root, cfg: GrpcConfig): Promise<protobufTypes.Method> {
  const pb = await protobuf();
  const svc = allServices(pb, root).find((s) => fullName(s) === cfg.service) ?? allServices(pb, root).find((s) => s.name === cfg.service);
  if (!svc) throw new GrpcMessageError(`Service ${cfg.service} is not in the .proto files`);
  const m = svc.methods[cfg.method];
  if (!m) throw new GrpcMessageError(`Method ${cfg.method} is not in ${fullName(svc)}`);
  m.resolve();
  if (m.requestStream) throw new GrpcMessageError('gRPC-Web supports unary and server-streaming methods only');
  return m;
}

/** protobufjs codec over .proto sources (`sources` overrides cfg.protoSources, e.g. files read by the CLI). */
export function protobufjsCodec(sources?: ProtoSource[]): GrpcWebCodec {
  const srcs = (cfg: GrpcConfig) => sources ?? cfg.protoSources ?? [];
  return {
    describe: (cfg) => describeSources(srcs(cfg)),
    async encode(cfg, json) {
      const root = await rootFromSources(srcs(cfg));
      const method = await findMethod(root, cfg);
      const type = method.resolvedRequestType as protobufTypes.Type;
      let obj: unknown;
      try {
        obj = JSON.parse(json.trim() || '{}');
      } catch (e) {
        throw new GrpcMessageError(`The message is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new GrpcMessageError('The message must be a JSON object');
      const known = new Set(type.fieldsArray.map((f) => f.name));
      const snake = new Map(type.fieldsArray.map((f) => [f.name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), f.name]));
      const normalised: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        const name = known.has(k) ? k : snake.get(k);
        if (!name) throw new GrpcMessageError(`The message does not match ${fullName(type)}: unknown field "${k}"`);
        normalised[name] = v;
      }
      return { path: `/${fullName(method.parent as protobufTypes.Service)}/${method.name}`, bytes: type.encode(type.fromObject(normalised)).finish() };
    },
    async decode(cfg, payloads) {
      const root = await rootFromSources(srcs(cfg));
      const output = (await findMethod(root, cfg)).resolvedResponseType as protobufTypes.Type;
      return payloads.map((p) => JSON.stringify(output.toObject(output.decode(p), TO_OBJECT), null, 2));
    },
  };
}

/** grpc://h:p → http://h:p, grpcs:// → https:// (gRPC-Web is plain HTTP). */
export function grpcWebBase(url: string): string {
  const t = url.trim().replace(/\/+$/, '');
  if (/^grpcs:\/\//i.test(t)) return `https://${t.slice(8)}`;
  if (/^grpc:\/\//i.test(t)) return `http://${t.slice(7)}`;
  return /^https?:\/\//i.test(t) ? t : `http://${t}`;
}

function frame(flag: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = flag;
  new DataView(out.buffer).setUint32(1, payload.length);
  out.set(payload, 5);
  return out;
}

/** The HTTP request for a gRPC-Web text call; `prepared` supplies URL, metadata headers and the JSON message. */
export async function grpcWebRequest(prepared: PreparedRequest, cfg: GrpcConfig, codec: GrpcWebCodec): Promise<PreparedRequest> {
  const { path, bytes } = await codec.encode(cfg, prepared.body ?? '');
  const headers = prepared.headers.filter(([k]) => !/^(content-type|accept|content-length)$/i.test(k));
  return {
    ...prepared,
    method: 'POST',
    url: `${grpcWebBase(prepared.url)}${path}`,
    headers: [...headers, ['Content-Type', 'application/grpc-web-text'], ['Accept', 'application/grpc-web-text'], ['X-Grpc-Web', '1'], ['X-User-Agent', 'pigeon']],
    body: toBase64(frame(0, bytes)),
    multipart: undefined,
  };
}

/** Text-mode bodies may be several base64 chunks back to back (each with its own padding). */
function decodeTextBody(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, '');
  const parts = clean.match(/[^=]+=*/g) ?? [];
  const chunks = parts.map((p) => fromBase64(p));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** HTTP response of a gRPC-Web call → the same result shape as native gRPC. */
export async function parseGrpcWebResponse(res: HttpResponsePayload, cfg: GrpcConfig, codec: GrpcWebCodec): Promise<GrpcCallResult> {
  const metadata: Array<[string, string]> = res.headers.filter((h) => !/^(content-type|content-length|date|server|connection|transfer-encoding|access-control-.*|vary)$/i.test(h.key)).map((h) => [h.key.toLowerCase(), h.value]);
  const trailers = new Map<string, string>();
  const payloads: Uint8Array[] = [];
  const contentType = res.headers.find((h) => h.key.toLowerCase() === 'content-type')?.value ?? '';
  if (res.status !== 200 && !metadata.some(([k]) => k === 'grpc-status')) {
    // Not a gRPC-Web answer at all: map the HTTP status like the gRPC spec does.
    const code = res.status === 400 ? 13 : res.status === 401 ? 16 : res.status === 403 ? 7 : res.status === 404 ? 12 : [429, 502, 503, 504].includes(res.status) ? 14 : 2;
    return { code, codeName: GRPC_CODES[code], statusMessage: `HTTP ${res.status} ${res.statusText} (is this a gRPC-Web endpoint?)`, metadata, responses: [], timeMs: res.timeMs };
  }
  if (res.body) {
    const bytes = res.isBase64 ? (/grpc-web-text/i.test(contentType) ? decodeTextBody(bytesText(fromBase64(res.body))) : fromBase64(res.body)) : /grpc-web-text/i.test(contentType) || !/proto/i.test(contentType) ? decodeTextBody(res.body) : textBytes(res.body);
    let off = 0;
    while (off + 5 <= bytes.length) {
      const flag = bytes[off];
      const len = new DataView(bytes.buffer, bytes.byteOffset + off + 1, 4).getUint32(0);
      const payload = bytes.subarray(off + 5, off + 5 + len);
      off += 5 + len;
      if (flag & 0x80) {
        for (const line of bytesText(payload).split(/\r?\n/)) {
          const i = line.indexOf(':');
          if (i > 0) trailers.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
        }
      } else payloads.push(payload);
    }
  }
  const responses = payloads.length ? await codec.decode(cfg, payloads) : [];
  const header = (k: string) => trailers.get(k) ?? metadata.find(([n]) => n === k)?.[1];
  const code = Number(header('grpc-status') ?? 0);
  let message = header('grpc-message') ?? '';
  try {
    message = decodeURIComponent(message);
  } catch {
    /* keep as is */
  }
  const all = [...metadata.filter(([k]) => k !== 'grpc-status' && k !== 'grpc-message'), ...[...trailers].filter(([k]) => k !== 'grpc-status' && k !== 'grpc-message')];
  return { code, codeName: GRPC_CODES[code] ?? 'UNKNOWN', statusMessage: message, metadata: all, responses, timeMs: res.timeMs };
}

/** One gRPC-Web call through any HTTP sender. */
export async function invokeGrpcWeb(prepared: PreparedRequest, cfg: GrpcConfig, codec: GrpcWebCodec, send: (p: PreparedRequest) => Promise<HttpResponsePayload>): Promise<GrpcCallResult> {
  if (!cfg.protoSources?.length && !cfg.protoFiles?.length) throw new GrpcMessageError('gRPC-Web needs the .proto files of the service (Import .proto…)');
  return parseGrpcWebResponse(await send(await grpcWebRequest(prepared, cfg, codec)), cfg, codec);
}
