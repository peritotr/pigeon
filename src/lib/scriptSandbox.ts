/**
 * Pre-request scripts run in QuickJS compiled to WebAssembly: a separate JavaScript engine with no
 * network, file, DOM or app (Tauri IPC) access. The only way out is the plain data returned at the
 * end. Time and memory are capped, so a hostile or buggy script from an imported collection can
 * neither read local files and keychain secrets nor freeze the app.
 *
 * The API is a subset of Postman's `pm` object (plus `console` and a `CryptoJS` subset), so common
 * imported scripts keep working.
 */
import { bytesText, fromBase64, fromHex, hash, hmac, textBytes, toBase64, toHex, type HashAlgorithm } from './hash';

export interface ScriptHeader {
  key: string;
  value: string;
}

export interface ScriptRequest {
  method: string;
  url: string;
  headers: ScriptHeader[];
  body: string;
}

export interface ScriptInput {
  script: string;
  request: ScriptRequest;
  /** Every variable in scope, already merged (data row > environment > Global). */
  variables: Record<string, string>;
  /** Active environment (null name when none is active). */
  environment: { name: string | null; values: Record<string, string> };
  globals: Record<string, string>;
  info: { requestName: string; iteration: number };
}

export interface ScriptLog {
  level: 'log' | 'info' | 'warn' | 'error';
  text: string;
}

export interface ScriptOutput {
  request: ScriptRequest;
  /** pm.variables.set: only for this request. */
  localVariables: Record<string, string>;
  environmentSet: Record<string, string>;
  environmentUnset: string[];
  globalsSet: Record<string, string>;
  globalsUnset: string[];
  logs: ScriptLog[];
  /** Set when the script threw, did not compile or hit a limit; the request must not be sent. */
  error?: string;
  durationMs: number;
}

export interface ScriptLimits {
  timeoutMs: number;
  memoryBytes: number;
}

export const DEFAULT_LIMITS: ScriptLimits = { timeoutMs: 1000, memoryBytes: 32 * 1024 * 1024 };

const MAX_LOGS = 200;
const MAX_LOG_CHARS = 4000;
const MAX_OUTPUT_CHARS = 2 * 1024 * 1024;

/** Builds `pm`, `console`, `CryptoJS`, `btoa`/`atob` from `__input` and the `__host` bridge. */
const PRELUDE = String.raw`
"use strict";
const __in = JSON.parse(__input);
const __req = __in.request;
const __out = { local: {}, envSet: {}, envUnset: [], globSet: {}, globUnset: [], logs: [] };
const __has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const __fmt = (v) => {
  if (typeof v === 'string') return v;
  if (v instanceof Error) return String(v.stack || v);
  try { const s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch (e) { return String(v); }
};
const __log = (level) => (...args) => {
  if (__out.logs.length < ${MAX_LOGS}) __out.logs.push({ level, text: args.map(__fmt).join(' ').slice(0, ${MAX_LOG_CHARS}) });
};
globalThis.console = { log: __log('log'), info: __log('info'), warn: __log('warn'), error: __log('error'), debug: __log('log') };

const __str = (v) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const __replaceIn = (text, get) => String(text).replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, n) => { const v = get(n.trim()); return v === undefined ? m : v; });

const __envValues = Object.assign({}, __in.environment.values);
const __globValues = Object.assign({}, __in.globals);
const __varGet = (n) => {
  if (__has(__out.local, n)) return __out.local[n];
  if (__has(__out.envSet, n)) return __out.envSet[n];
  if (__out.envUnset.includes(n)) return __has(__globValues, n) ? __globValues[n] : undefined;
  return __has(__in.variables, n) ? __in.variables[n] : undefined;
};

const __scope = (values, set, unset, label) => ({
  get: (n) => (__has(values, n) ? values[n] : undefined),
  has: (n) => __has(values, n),
  set: (n, v) => {
    n = String(n);
    if (label === 'environment' && __in.environment.name === null) {
      console.warn('pm.environment.set("' + n + '") ignored: no environment is active. Use pm.variables.set for this request or pm.globals.set.');
      return;
    }
    values[n] = __str(v); set[n] = values[n];
    const i = unset.indexOf(n); if (i >= 0) unset.splice(i, 1);
  },
  unset: (n) => { n = String(n); delete values[n]; delete set[n]; if (!unset.includes(n)) unset.push(n); },
  toObject: () => Object.assign({}, values),
  replaceIn: (t) => __replaceIn(t, (n) => (__has(values, n) ? values[n] : undefined)),
});

const __headers = {
  get: (k) => { const h = __req.headers.find((x) => x.key.toLowerCase() === String(k).toLowerCase()); return h ? h.value : undefined; },
  has: (k) => __req.headers.some((x) => x.key.toLowerCase() === String(k).toLowerCase()),
  add: (h) => { if (h && h.key) __req.headers.push({ key: String(h.key), value: __str(h.value) }); },
  upsert: (h) => {
    if (!h || !h.key) return;
    const hit = __req.headers.find((x) => x.key.toLowerCase() === String(h.key).toLowerCase());
    if (hit) hit.value = __str(h.value); else __req.headers.push({ key: String(h.key), value: __str(h.value) });
  },
  remove: (k) => { __req.headers = __req.headers.filter((x) => x.key.toLowerCase() !== String(k).toLowerCase()); },
  toObject: () => Object.fromEntries(__req.headers.map((h) => [h.key, h.value])),
  each: (fn) => __req.headers.slice().forEach((h) => fn({ key: h.key, value: h.value })),
};

globalThis.pm = {
  info: { requestName: __in.info.requestName, iteration: __in.info.iteration, eventName: 'prerequest' },
  variables: {
    get: __varGet,
    has: (n) => __varGet(n) !== undefined,
    set: (n, v) => { __out.local[String(n)] = __str(v); },
    unset: (n) => { delete __out.local[String(n)]; },
    replaceIn: (t) => __replaceIn(t, __varGet),
    toObject: () => { const o = Object.assign({}, __in.variables, __out.envSet, __out.local); return o; },
  },
  environment: Object.assign(__scope(__envValues, __out.envSet, __out.envUnset, 'environment'), { name: __in.environment.name }),
  globals: __scope(__globValues, __out.globSet, __out.globUnset, 'globals'),
  request: {
    get url() { return new String(__req.url); },
    set url(v) { __req.url = String(v); },
    get method() { return __req.method; },
    set method(v) { __req.method = String(v).toUpperCase(); },
    headers: __headers,
    addHeader: (h) => __headers.add(h),
    removeHeader: (k) => __headers.remove(k),
    body: {
      get raw() { return __req.body; },
      set raw(v) { __req.body = __str(v); },
      update: (v) => { __req.body = typeof v === 'object' && v !== null && 'raw' in v ? __str(v.raw) : __str(v); },
      toString: () => __req.body,
    },
  },
  sendRequest: () => { throw new Error('pm.sendRequest is not available: scripts run sandboxed without network access'); },
};

const __wa = (hex) => ({ __hex: hex, sigBytes: hex.length / 2, toString(enc) { return (enc || __enc.Hex).stringify(this); } });
const __hexOf = (m) => (m && typeof m === 'object' && typeof m.__hex === 'string' ? m.__hex : __host('utf8hex', __str(m)));
const __enc = {
  Hex: { stringify: (w) => w.__hex, parse: (h) => __wa(__host('normhex', String(h))) },
  Base64: { stringify: (w) => __host('hex2b64', w.__hex), parse: (b) => __wa(__host('b642hex', String(b))) },
  Utf8: { stringify: (w) => __host('hex2utf8', w.__hex), parse: (s) => __wa(__host('utf8hex', String(s))) },
};
const __digest = (alg) => (m) => __wa(__host('hash', alg, __hexOf(m)));
const __mac = (alg) => (m, k) => __wa(__host('hmac', alg, __hexOf(m), __hexOf(k)));
globalThis.CryptoJS = {
  SHA256: __digest('sha256'), SHA1: __digest('sha1'), MD5: __digest('md5'),
  HmacSHA256: __mac('sha256'), HmacSHA1: __mac('sha1'), HmacMD5: __mac('md5'),
  enc: __enc,
};
globalThis.btoa = (s) => __host('btoa', String(s));
globalThis.atob = (s) => __host('atob', String(s));

let __error = null;
try {
  (new Function(__in.script))();
} catch (e) {
  __error = e instanceof Error ? (e.name + ': ' + e.message + (e.stack ? '\n' + e.stack : '')) : 'Uncaught ' + __fmt(e);
}
JSON.stringify({ request: __req, local: __out.local, envSet: __out.envSet, envUnset: __out.envUnset, globSet: __out.globSet, globUnset: __out.globUnset, logs: __out.logs, error: __error });
`;

/** Host side of `__host(op, ...)`: byte helpers the guest cannot do safely or quickly itself. */
function hostOp(op: string, a = '', b = '', c = ''): string {
  switch (op) {
    case 'utf8hex':
      return toHex(textBytes(a));
    case 'hex2utf8':
      return bytesText(fromHex(a));
    case 'normhex':
      return toHex(fromHex(a.trim()));
    case 'hex2b64':
      return toBase64(fromHex(a));
    case 'b642hex':
      return toHex(fromBase64(a));
    case 'btoa':
      if (/[^\u0000-ÿ]/.test(a)) throw new Error("btoa: the string contains characters outside of the Latin1 range");
      return toBase64(Uint8Array.from(a, (ch) => ch.charCodeAt(0)));
    case 'atob':
      return String.fromCharCode(...fromBase64(a));
    case 'hash':
      return toHex(hash(algorithm(a), fromHex(b)));
    case 'hmac':
      return toHex(hmac(algorithm(a), fromHex(c), fromHex(b)));
    default:
      throw new Error(`Unknown host operation ${op}`);
  }
}

function algorithm(a: string): HashAlgorithm {
  if (a === 'sha256' || a === 'sha1' || a === 'md5') return a;
  throw new Error(`Unsupported hash ${a}`);
}

type QuickJS = Awaited<ReturnType<typeof import('quickjs-emscripten-core').newQuickJSWASMModuleFromVariant>>;
let engine: Promise<{ module: QuickJS; deadline: typeof import('quickjs-emscripten-core').shouldInterruptAfterDeadline }> | null = null;

/** Loaded on first use only (about 1 MB of WebAssembly). */
function loadEngine() {
  engine ??= (async () => {
    const [core, variant] = await Promise.all([import('quickjs-emscripten-core'), import('@jitl/quickjs-singlefile-browser-release-sync')]);
    return { module: await core.newQuickJSWASMModuleFromVariant(variant.default), deadline: core.shouldInterruptAfterDeadline };
  })().catch((e) => {
    engine = null;
    throw e;
  });
  return engine;
}

const asRecord = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
  return out;
};
const asList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function asRequest(v: unknown, fallback: ScriptRequest): ScriptRequest {
  if (!v || typeof v !== 'object') return fallback;
  const r = v as Record<string, unknown>;
  const headers = Array.isArray(r.headers)
    ? r.headers.filter((h): h is ScriptHeader => !!h && typeof h === 'object' && typeof h.key === 'string' && typeof h.value === 'string').map((h) => ({ key: h.key, value: h.value }))
    : fallback.headers;
  return {
    method: typeof r.method === 'string' ? r.method : fallback.method,
    url: typeof r.url === 'string' ? r.url : fallback.url,
    headers,
    body: typeof r.body === 'string' ? r.body : fallback.body,
  };
}

function limitMessage(message: string, limits: ScriptLimits): string | null {
  if (/interrupted/i.test(message)) return `Script stopped after ${limits.timeoutMs} ms (time limit)`;
  if (/out of memory/i.test(message)) return 'Script stopped: memory limit reached';
  if (/stack overflow|maximum call stack/i.test(message)) return 'Script stopped: stack overflow';
  return null;
}

export async function runPreRequestScript(input: ScriptInput, limits: ScriptLimits = DEFAULT_LIMITS): Promise<ScriptOutput> {
  const started = Date.now();
  const failed = (error: string, logs: ScriptLog[] = []): ScriptOutput => ({
    request: input.request,
    localVariables: {},
    environmentSet: {},
    environmentUnset: [],
    globalsSet: {},
    globalsUnset: [],
    logs,
    error,
    durationMs: Date.now() - started,
  });

  const { module, deadline } = await loadEngine();
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(512 * 1024);
  runtime.setInterruptHandler(deadline(Date.now() + limits.timeoutMs));
  const vm = runtime.newContext();
  try {
    vm.newString(JSON.stringify(input)).consume((h) => vm.setProp(vm.global, '__input', h));
    vm.newFunction('__host', (...args) => {
      try {
        const [op, a, b, c] = args.map((h) => vm.getString(h));
        return vm.newString(hostOp(op, a, b, c));
      } catch (e) {
        return { error: vm.newError(e instanceof Error ? e.message : String(e)) };
      }
    }).consume((h) => vm.setProp(vm.global, '__host', h));

    const result = vm.evalCode(PRELUDE, 'pre-request.js');
    if (result.error) {
      const err = vm.dump(result.error) as { name?: string; message?: string } | string;
      result.error.dispose();
      const message = typeof err === 'string' ? err : `${err?.name ?? 'Error'}: ${err?.message ?? ''}`;
      return failed(limitMessage(message, limits) ?? message);
    }
    const text = vm.getString(result.value);
    result.value.dispose();
    if (text.length > MAX_OUTPUT_CHARS) return failed('Script output is too large');
    const raw = JSON.parse(text) as Record<string, unknown>;
    const logs = Array.isArray(raw.logs) ? (raw.logs as ScriptLog[]).filter((l) => l && typeof l.text === 'string') : [];
    return {
      request: asRequest(raw.request, input.request),
      localVariables: asRecord(raw.local),
      environmentSet: asRecord(raw.envSet),
      environmentUnset: asList(raw.envUnset),
      globalsSet: asRecord(raw.globSet),
      globalsUnset: asList(raw.globUnset),
      logs,
      ...(typeof raw.error === 'string' ? { error: limitMessage(raw.error, limits) ?? raw.error } : {}),
      durationMs: Date.now() - started,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return failed(limitMessage(message, limits) ?? message);
  } finally {
    try {
      vm.dispose();
      runtime.dispose();
    } catch {
      // QuickJS can leak objects after a stack overflow and then aborts in JS_FreeRuntime. The
      // WebAssembly instance is unusable afterwards: drop it so the next script gets a fresh one.
      engine = null;
    }
  }
}
