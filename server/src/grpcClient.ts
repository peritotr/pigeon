/**
 * gRPC client for Node (web proxy and CLI): @grpc/grpc-js for the transport, protobufjs for
 * schemas from server reflection (FileDescriptorProtos) or .proto files, messages as JSON.
 * Mirrors src-tauri/src/grpc.rs: the same results for the same calls.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import tls from 'node:tls';
import * as grpc from '@grpc/grpc-js';
import protobuf from 'protobufjs';
import 'protobufjs/ext/descriptor/index.js';

export interface GrpcTlsOptions {
  caFiles?: string[];
  clientCert?: { certFile: string; keyFile: string };
}

export interface ProtoSource {
  name: string;
  content: string;
}

export interface GrpcTarget {
  url: string;
  protoFiles?: string[];
  /** .proto files by content (the browser uploads these; no paths involved). */
  protoSources?: ProtoSource[];
  importPaths?: string[];
  tls?: GrpcTlsOptions;
  verifySsl?: boolean;
  timeoutMs?: number;
}

export interface GrpcCall extends GrpcTarget {
  requestId?: string;
  service: string;
  method: string;
  messages: string[];
  metadata?: Array<[string, string]>;
}

export interface MethodInfo {
  name: string;
  inputType: string;
  outputType: string;
  clientStreaming: boolean;
  serverStreaming: boolean;
  template: string;
}

export interface ServiceInfo {
  name: string;
  methods: MethodInfo[];
}

export interface GrpcResult {
  code: number;
  codeName: string;
  statusMessage: string;
  metadata: Array<[string, string]>;
  responses: string[];
  timeMs: number;
}

/** Error with the same kind/code shape as the HTTP proxy uses. */
export class GrpcClientError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid_request' | 'network' | 'timeout' | 'cancelled' | 'internal' = 'invalid_request',
    readonly code = kind === 'network' ? 'NETWORK_ERROR' : kind === 'timeout' ? 'TIMEOUT' : kind === 'cancelled' ? 'CANCELLED' : 'INVALID_REQUEST',
  ) {
    super(message);
  }
}

const CODE_NAMES = ['OK', 'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS', 'UNAUTHENTICATED'];
const MAX_RESPONSES = 10_000;
const TO_OBJECT: protobuf.IConversionOptions = { longs: String, enums: String, bytes: String, defaults: true, arrays: true, objects: true, json: true };

// ---------- target ----------

/** grpc://host:port (plaintext), grpcs://host:port (TLS); http(s):// and bare host:port too. */
export function parseTarget(url: string): { address: string; secure: boolean } {
  const t = url.trim();
  const m = /^(grpcs?|https?):\/\/(.*)$/i.exec(t);
  const scheme = m?.[1].toLowerCase();
  const secure = scheme === 'grpcs' || scheme === 'https';
  const authority = (m ? m[2] : t).split('/')[0];
  if (!authority || /\s/.test(authority)) throw new GrpcClientError(`Invalid gRPC address "${url}"; use grpc://host:port or grpcs://host:port`);
  const hasPort = /:\d+$/.test(authority) && !authority.endsWith(']');
  return { address: hasPort ? authority : `${authority}:${secure ? 443 : 80}`, secure };
}

async function credentials(target: GrpcTarget, secure: boolean): Promise<grpc.ChannelCredentials> {
  if (!secure) return grpc.credentials.createInsecure();
  if (target.verifySsl === false) throw new GrpcClientError('gRPC over TLS always verifies the server certificate; trust its CA instead (--ca or Settings → Certificates)');
  const extra = await Promise.all((target.tls?.caFiles ?? []).map((f) => readFile(f, 'utf8')));
  const roots = extra.length ? Buffer.from([...tls.rootCertificates, ...extra].join('\n')) : null;
  const cc = target.tls?.clientCert;
  const [key, cert] = cc ? await Promise.all([readFile(cc.keyFile), readFile(cc.certFile)]) : [null, null];
  return grpc.credentials.createSsl(roots, key, cert);
}

/** Blocks private addresses (web proxy with PROXY_BLOCK_PRIVATE) before connecting. */
export type AddressGuard = (host: string) => Promise<void>;

async function client(target: GrpcTarget, guard?: AddressGuard): Promise<grpc.Client> {
  const { address, secure } = parseTarget(target.url);
  if (guard) await guard(address.replace(/:\d+$/, '').replace(/^\[|\]$/g, ''));
  return new grpc.Client(address, await credentials(target, secure), { 'grpc.max_receive_message_length': 64 * 1024 * 1024 });
}

// ---------- schema ----------

const REFLECTION_JSON = (pkg: string) => ({
  nested: {
    [pkg.split('.')[0]]: {
      nested: {
        [pkg.split('.')[1]]: {
          nested: {
            [pkg.split('.')[2]]: {
              nested: {
                ServerReflectionRequest: {
                  oneofs: { messageRequest: { oneof: ['fileByFilename', 'fileContainingSymbol', 'listServices'] } },
                  fields: { host: { type: 'string', id: 1 }, fileByFilename: { type: 'string', id: 3 }, fileContainingSymbol: { type: 'string', id: 4 }, listServices: { type: 'string', id: 7 } },
                },
                ServerReflectionResponse: {
                  fields: {
                    fileDescriptorResponse: { type: 'FileDescriptorResponse', id: 4 },
                    listServicesResponse: { type: 'ListServiceResponse', id: 6 },
                    errorResponse: { type: 'ErrorResponse', id: 7 },
                  },
                },
                FileDescriptorResponse: { fields: { fileDescriptorProto: { rule: 'repeated', type: 'bytes', id: 1 } } },
                ListServiceResponse: { fields: { service: { rule: 'repeated', type: 'ServiceResponse', id: 1 } } },
                ServiceResponse: { fields: { name: { type: 'string', id: 1 } } },
                ErrorResponse: { fields: { errorCode: { type: 'int32', id: 1 }, errorMessage: { type: 'string', id: 2 } } },
              },
            },
          },
        },
      },
    },
  },
});

interface ReflectionResponse {
  fileDescriptorResponse?: { fileDescriptorProto: Uint8Array[] };
  listServicesResponse?: { service: Array<{ name: string }> };
  errorResponse?: { errorCode: number; errorMessage: string };
}

async function reflectFiles(c: grpc.Client, version: 'v1' | 'v1alpha', deadline: number): Promise<Map<string, Uint8Array>> {
  const pkg = `grpc.reflection.${version}`;
  const root = protobuf.Root.fromJSON(REFLECTION_JSON(pkg));
  const Req = root.lookupType(`${pkg}.ServerReflectionRequest`);
  const Res = root.lookupType(`${pkg}.ServerReflectionResponse`);
  const ask = (req: Record<string, string>) =>
    new Promise<ReflectionResponse>((resolve, reject) => {
      const call = c.makeBidiStreamRequest(
        `/${pkg}.ServerReflection/ServerReflectionInfo`,
        (o: Record<string, string>) => Buffer.from(Req.encode(Req.fromObject(o)).finish()),
        (b: Buffer) => Res.toObject(Res.decode(b), { defaults: false }) as ReflectionResponse,
        new grpc.Metadata(),
        { deadline },
      );
      let done = false;
      call.on('data', (r: ReflectionResponse) => {
        if (done) return;
        done = true;
        call.cancel();
        if (r.errorResponse) reject(Object.assign(new Error(r.errorResponse.errorMessage), { code: r.errorResponse.errorCode }));
        else resolve(r);
      });
      call.on('error', (e: grpc.ServiceError) => {
        if (!done) reject(e);
        done = true;
      });
      call.write(req);
      call.end();
    });
  const services = (await ask({ host: '', listServices: '' })).listServicesResponse?.service.map((s) => s.name) ?? [];
  const files = new Map<string, Uint8Array>();
  const FileProto = (protobuf as unknown as { descriptor: { FileDescriptorProto: protobuf.Type } }).descriptor.FileDescriptorProto;
  const add = (r: ReflectionResponse) => {
    for (const bytes of r.fileDescriptorResponse?.fileDescriptorProto ?? []) {
      const fd = FileProto.decode(bytes) as unknown as { name: string };
      files.set(fd.name, bytes);
    }
  };
  for (const s of services.filter((n) => !n.startsWith('grpc.reflection.'))) add(await ask({ host: '', fileContainingSymbol: s }));
  for (let i = 0; i < 64; i++) {
    const missing = new Set<string>();
    for (const bytes of files.values()) for (const d of (FileProto.decode(bytes) as unknown as { dependency: string[] }).dependency ?? []) if (!files.has(d)) missing.add(d);
    if (!missing.size) break;
    for (const name of missing) add(await ask({ host: '', fileByFilename: name }));
  }
  return files;
}

/** FileDescriptorSet bytes: field 1 (length-delimited) per file. */
function descriptorSet(files: Iterable<Uint8Array>): Uint8Array {
  const w = protobuf.Writer.create();
  for (const f of files) w.uint32(10).bytes(f);
  return w.finish();
}

async function rootFromReflection(target: GrpcTarget, guard?: AddressGuard): Promise<protobuf.Root> {
  const c = await client(target, guard);
  const deadline = Date.now() + (target.timeoutMs ?? 15_000);
  try {
    let files: Map<string, Uint8Array>;
    try {
      files = await reflectFiles(c, 'v1', deadline);
    } catch (e) {
      if ((e as grpc.ServiceError).code !== grpc.status.UNIMPLEMENTED) throw e;
      files = await reflectFiles(c, 'v1alpha', deadline);
    }
    return (protobuf.Root as unknown as { fromDescriptor(b: Uint8Array): protobuf.Root }).fromDescriptor(descriptorSet(files.values())).resolveAll() as protobuf.Root;
  } catch (e) {
    const se = e as grpc.ServiceError;
    if (se.code === grpc.status.UNIMPLEMENTED) throw new GrpcClientError('The server does not support reflection; import its .proto files instead');
    if (se.code === grpc.status.UNAVAILABLE) throw new GrpcClientError(`Cannot connect to ${target.url}: ${se.details || se.message}`, 'network', /ECONNREFUSED|refused/i.test(se.details ?? '') ? 'ECONNREFUSED' : 'NETWORK_ERROR');
    if (e instanceof GrpcClientError) throw e;
    throw new GrpcClientError(`Reflection failed: ${se.details || se.message}`);
  } finally {
    c.close();
  }
}

async function rootFromProtos(files: string[], importPaths: string[]): Promise<protobuf.Root> {
  if (!files.length) throw new GrpcClientError('No .proto files given');
  for (const f of files) if (!f.endsWith('.proto')) throw new GrpcClientError(`${f} is not a .proto file`);
  const dirs = [...importPaths, ...files.map((f) => path.dirname(f))];
  const root = new protobuf.Root();
  root.resolvePath = (origin, target) => {
    if (path.isAbsolute(target)) return target;
    for (const d of [path.dirname(origin), ...dirs]) {
      const candidate = path.resolve(d, target);
      if (existsSync(candidate)) return candidate;
    }
    return target; // protobufjs bundles google/protobuf/*.proto
  };
  try {
    await root.load(files, { keepCase: false });
    return root.resolveAll() as protobuf.Root;
  } catch (e) {
    throw new GrpcClientError(`Cannot compile the .proto files: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Parses in-memory .proto sources; imports between them by file name, google/protobuf/* built in. */
export function rootFromSources(sources: ProtoSource[]): protobuf.Root {
  const root = new protobuf.Root();
  const byName = new Map(sources.map((s) => [s.name.split(/[\\/]/).pop() as string, s.content]));
  const seen = new Set<string>();
  const load = (name: string, content: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const parsed = protobuf.parse(content, root, { keepCase: false });
    for (const imp of [...(parsed.imports ?? []), ...(parsed.weakImports ?? [])]) {
      const base = imp.split('/').pop() as string;
      if (imp.startsWith('google/protobuf/')) {
        const common = (protobuf.common as unknown as { get(n: string): { nested: Record<string, protobuf.AnyNestedObject> } | null }).get(imp);
        if (common) root.addJSON(common.nested);
        continue;
      }
      const src = byName.get(base);
      if (src === undefined) throw new GrpcClientError(`${name} imports ${imp}, which was not provided; add that .proto file too`);
      load(base, src);
    }
  };
  try {
    for (const [name, content] of byName) load(name, content);
    return root.resolveAll() as protobuf.Root;
  } catch (e) {
    if (e instanceof GrpcClientError) throw e;
    throw new GrpcClientError(`Cannot read the .proto files: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function loadRoot(target: GrpcTarget, guard?: AddressGuard): Promise<protobuf.Root> {
  if (!target.protoFiles?.length && target.protoSources?.length) return rootFromSources(target.protoSources);
  return target.protoFiles?.length ? rootFromProtos(target.protoFiles, target.importPaths ?? []) : rootFromReflection(target, guard);
}

function services(root: protobuf.Root): protobuf.Service[] {
  const out: protobuf.Service[] = [];
  const walk = (ns: protobuf.NamespaceBase) => {
    for (const o of ns.nestedArray) {
      if (o instanceof protobuf.Service) out.push(o);
      if (o instanceof protobuf.Namespace || o instanceof protobuf.Type || o instanceof protobuf.Service) walk(o as protobuf.NamespaceBase);
    }
  };
  walk(root);
  return out;
}

const fullName = (o: protobuf.ReflectionObject) => o.fullName.replace(/^\./, '');

/** JSON skeleton: every field with its default; singular message fields filled up to 3 levels. */
export function template(type: protobuf.Type, depth = 0): Record<string, unknown> {
  const obj = type.toObject(type.create({}), TO_OBJECT) as Record<string, unknown>;
  for (const f of type.fieldsArray) {
    f.resolve();
    if (f.resolvedType instanceof protobuf.Type && !f.repeated && !f.map && depth < 3 && !fullName(f.resolvedType).startsWith('google.protobuf.')) obj[f.name] = template(f.resolvedType, depth + 1);
  }
  return obj;
}

export function describeRoot(root: protobuf.Root): ServiceInfo[] {
  return services(root)
    .filter((s) => !fullName(s).startsWith('grpc.reflection.'))
    .map((s) => ({
      name: fullName(s),
      methods: s.methodsArray.map((m) => {
        m.resolve();
        return {
          name: m.name,
          inputType: fullName(m.resolvedRequestType as protobuf.Type),
          outputType: fullName(m.resolvedResponseType as protobuf.Type),
          clientStreaming: !!m.requestStream,
          serverStreaming: !!m.responseStream,
          template: JSON.stringify(template(m.resolvedRequestType as protobuf.Type), null, 2),
        };
      }),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function describeGrpc(target: GrpcTarget, guard?: AddressGuard): Promise<ServiceInfo[]> {
  return describeRoot(await loadRoot(target, guard));
}

// ---------- call ----------

function findMethod(root: protobuf.Root, service: string, method: string): protobuf.Method {
  const svc = services(root).find((s) => fullName(s) === service) ?? services(root).find((s) => s.name === service);
  if (!svc) throw new GrpcClientError(`Service ${service} is not in the schema`);
  const m = svc.methods[method];
  if (!m) throw new GrpcClientError(`Method ${method} is not in ${fullName(svc)}`);
  m.resolve();
  return m;
}

/** Proto3 JSON → message; unknown top-level fields are an error (like the desktop client). */
function toMessage(type: protobuf.Type, text: string, index: number): protobuf.Message {
  let obj: unknown;
  try {
    obj = JSON.parse(text.trim() || '{}');
  } catch (e) {
    throw new GrpcClientError(`Message ${index + 1} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new GrpcClientError(`Message ${index + 1} must be a JSON object`);
  const known = new Set(type.fieldsArray.flatMap((f) => [f.name, (f as unknown as { options?: { json_name?: string } }).options?.json_name ?? f.name]));
  const snake = new Map(type.fieldsArray.map((f) => [f.name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), f.name]));
  const normalised: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const name = known.has(k) ? k : snake.get(k);
    if (!name) throw new GrpcClientError(`Message ${index + 1} does not match ${fullName(type)}: unknown field "${k}"`);
    normalised[name] = v;
  }
  try {
    return type.fromObject(normalised);
  } catch (e) {
    throw new GrpcClientError(`Message ${index + 1} does not match ${fullName(type)}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function metadataPairs(m: grpc.Metadata | undefined): Array<[string, string]> {
  if (!m) return [];
  const out: Array<[string, string]> = [];
  for (const [k, values] of Object.entries(m.getMap())) out.push([k, Buffer.isBuffer(values) ? values.toString('base64') : String(values)]);
  return out;
}

export interface InvokeOptions {
  guard?: AddressGuard;
  signal?: AbortSignal;
  onMessage?: (json: string) => void;
  /** Reuse a schema loaded earlier (describe) instead of reflecting again. */
  root?: protobuf.Root;
}

export async function invokeGrpc(call: GrpcCall, opts: InvokeOptions = {}): Promise<GrpcResult> {
  const started = Date.now();
  const cancelled = () => new GrpcClientError('Request cancelled', 'cancelled');
  if (opts.signal?.aborted) throw cancelled();
  const root = opts.root ?? (await loadRoot(call, opts.guard));
  if (opts.signal?.aborted) throw cancelled();
  const method = findMethod(root, call.service, call.method);
  const input = method.resolvedRequestType as protobuf.Type;
  const output = method.resolvedResponseType as protobuf.Type;
  const messages = call.messages.map((m, i) => toMessage(input, m, i));
  if (!method.requestStream && messages.length !== 1) throw new GrpcClientError(`${method.name} takes exactly one message`);
  const c = await client(call, opts.guard);
  const meta = new grpc.Metadata();
  for (const [k, v] of call.metadata ?? []) {
    const key = k.trim().toLowerCase();
    if (!key) continue;
    if (key.endsWith('-bin')) meta.add(key, Buffer.from(v));
    else meta.add(key, v);
  }
  const deadline = Date.now() + (call.timeoutMs ?? 30_000);
  const pathName = `/${fullName(method.parent as protobuf.Service)}/${method.name}`;
  const serialize = (m: protobuf.Message) => Buffer.from(input.encode(m).finish());
  const deserialize = (b: Buffer) => JSON.stringify(output.toObject(output.decode(b), TO_OBJECT), null, 2);

  const responses: string[] = [];
  let headers: Array<[string, string]> = [];
  const push = (json: string) => {
    opts.onMessage?.(json);
    if (responses.length < MAX_RESPONSES) responses.push(json);
  };
  const result = (status: grpc.StatusObject | grpc.ServiceError | null): GrpcResult => ({
    code: status?.code ?? 0,
    codeName: CODE_NAMES[status?.code ?? 0] ?? 'UNKNOWN',
    statusMessage: status?.details ?? '',
    metadata: [...headers, ...metadataPairs(status?.metadata)],
    responses,
    timeMs: Date.now() - started,
  });

  return new Promise<GrpcResult>((resolve, reject) => {
    let call_: grpc.ClientUnaryCall | grpc.ClientReadableStream<string> | grpc.ClientWritableStream<protobuf.Message> | grpc.ClientDuplexStream<protobuf.Message, string>;
    let settled = false;
    const finish = (status: grpc.StatusObject | null) => {
      if (settled) return;
      settled = true;
      c.close();
      if (status && status.code === grpc.status.CANCELLED && opts.signal?.aborted) return reject(new GrpcClientError('Request cancelled', 'cancelled'));
      if (status && status.code === grpc.status.UNAVAILABLE && responses.length === 0 && /connect|ECONNREFUSED|No connection/i.test(status.details)) {
        return reject(new GrpcClientError(`Cannot connect to ${call.url}: ${status.details}`, 'network', /ECONNREFUSED|refused/i.test(status.details) ? 'ECONNREFUSED' : 'NETWORK_ERROR'));
      }
      resolve(result(status));
    };
    const onStatus = (s: grpc.StatusObject) => finish(s.code === grpc.status.OK ? null : s);
    const unaryCb = (err: grpc.ServiceError | null, value?: string) => {
      if (value !== undefined && !err) push(value);
      // The status event carries the trailers; wait for it.
      if (err) finish(err);
    };
    const options = { deadline };
    if (!method.requestStream && !method.responseStream) {
      call_ = c.makeUnaryRequest(pathName, serialize, deserialize, messages[0], meta, options, unaryCb);
    } else if (!method.requestStream) {
      const s = c.makeServerStreamRequest(pathName, serialize, deserialize, messages[0], meta, options);
      s.on('data', push);
      s.on('error', () => undefined);
      call_ = s;
    } else if (!method.responseStream) {
      const s = c.makeClientStreamRequest(pathName, serialize, deserialize, meta, options, unaryCb);
      for (const m of messages) s.write(m);
      s.end();
      call_ = s;
    } else {
      const s = c.makeBidiStreamRequest(pathName, serialize, deserialize, meta, options);
      s.on('data', push);
      s.on('error', () => undefined);
      for (const m of messages) s.write(m);
      s.end();
      call_ = s;
    }
    call_.on('metadata', (m: grpc.Metadata) => (headers = metadataPairs(m)));
    call_.on('status', onStatus);
    if (opts.signal?.aborted) call_.cancel();
    else opts.signal?.addEventListener('abort', () => call_.cancel(), { once: true });
  });
}

// ---------- interactive streams ----------

export type StreamEvent = { kind: 'opened' } | { kind: 'headers'; metadata: Array<[string, string]> } | { kind: 'message'; json: string } | { kind: 'end'; result: GrpcResult };

export interface GrpcStream {
  send(json: string): void;
  /** Half-close: no more messages. */
  end(): void;
  cancel(): void;
  /** Resolves after the `end` event (or rejects when the call could not start). */
  done: Promise<void>;
}

/** Client/bidi streaming call driven message by message (same events as the desktop client). */
export async function openGrpcStream(call: GrpcCall, onEvent: (e: StreamEvent) => void, opts: { guard?: AddressGuard; root?: protobuf.Root } = {}): Promise<GrpcStream> {
  const started = Date.now();
  const root = opts.root ?? (await loadRoot(call, opts.guard));
  const method = findMethod(root, call.service, call.method);
  if (!method.requestStream) throw new GrpcClientError(`${method.name} is not a client or bidi streaming method`);
  const input = method.resolvedRequestType as protobuf.Type;
  const output = method.resolvedResponseType as protobuf.Type;
  const initial = call.messages.map((m, i) => toMessage(input, m, i));
  const c = await client(call, opts.guard);
  const meta = new grpc.Metadata();
  for (const [k, v] of call.metadata ?? []) {
    const key = k.trim().toLowerCase();
    if (key) meta.add(key, key.endsWith('-bin') ? Buffer.from(v) : v);
  }
  const pathName = `/${fullName(method.parent as protobuf.Service)}/${method.name}`;
  const serialize = (m: protobuf.Message) => Buffer.from(input.encode(m).finish());
  const deserialize = (b: Buffer) => JSON.stringify(output.toObject(output.decode(b), TO_OBJECT), null, 2);
  const responses: string[] = [];
  let headers: Array<[string, string]> = [];
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));
  const push = (json: string) => {
    onEvent({ kind: 'message', json });
    if (responses.length < MAX_RESPONSES) responses.push(json);
  };
  let finished = false;
  const finish = (status: grpc.StatusObject | null) => {
    if (finished) return;
    finished = true;
    c.close();
    onEvent({
      kind: 'end',
      result: {
        code: status?.code ?? 0,
        codeName: CODE_NAMES[status?.code ?? 0] ?? 'UNKNOWN',
        statusMessage: status?.details ?? '',
        metadata: [...headers, ...metadataPairs(status?.metadata)],
        responses,
        timeMs: Date.now() - started,
      },
    });
    resolveDone();
  };
  const s: grpc.ClientWritableStream<protobuf.Message> | grpc.ClientDuplexStream<protobuf.Message, string> = method.responseStream
    ? c.makeBidiStreamRequest(pathName, serialize, deserialize, meta, {})
    : c.makeClientStreamRequest(pathName, serialize, deserialize, meta, {}, (err, value) => {
        if (!err && value !== undefined) push(value);
      });
  if (method.responseStream) (s as grpc.ClientDuplexStream<protobuf.Message, string>).on('data', push);
  s.on('error', () => undefined);
  s.on('metadata', (m: grpc.Metadata) => {
    headers = metadataPairs(m);
    onEvent({ kind: 'headers', metadata: headers });
  });
  s.on('status', (st: grpc.StatusObject) => finish(st.code === grpc.status.OK ? null : st));
  for (const m of initial) s.write(m);
  let ended = false;
  return {
    send(json) {
      if (ended || finished) throw new GrpcClientError('The stream is not open (or its request side was ended)');
      s.write(toMessage(input, json, 0));
    },
    end() {
      if (!ended) s.end();
      ended = true;
    },
    cancel() {
      s.cancel();
    },
    done,
  };
}
