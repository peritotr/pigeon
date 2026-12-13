import { runAssertions } from '../src/lib/assertions';
import { resolveInheritedAuth } from '../src/lib/authInherit';
import { extractCaptures } from '../src/lib/captures';
import { tlsFor } from '../src/lib/certificates';
import { buildTokenRequest, isTokenExpired, oauth2CacheKey, parseTokenResponse, resolveOAuth2 } from '../src/lib/oauth2';
import { parsePostmanCollection } from '../src/lib/postmanCompat';
import { prepareRequest, type PreparedRequest } from '../src/lib/requestBuilder';
import { toEditableRequest } from '../src/lib/requestModel';
import { applyPreRequestScript, hasPreRequestScript } from '../src/lib/preRequest';
import { grpcPayload, grpcResponse } from '../src/lib/grpcModel';
import { invokeGrpcWeb, protobufjsCodec } from '../src/lib/grpcWeb';
import type { GrpcCallPayload, GrpcCallResult } from '../src/lib/platform/types';
import { withDataRow, type RunData } from '../src/lib/runData';
import { grpcOutcomeOf, outcomeOf, runLoad, type LoadOptions, type LoadResult, type LoadSnapshot, type Thresholds } from '../src/lib/loadTest';
import type { StoredCookie } from '../src/lib/cookieJar';
import { sendWithCookies } from '../src/lib/cookieSend';
import { sendWithDigest } from '../src/lib/digestAuth';
import { plannedSteps, requestsInRunOrder, stepStatus, type RunStep } from '../src/lib/runner';
import { resolveString, type ResolvedVariable } from '../src/lib/variableResolver';
import type { HttpResponsePayload } from '../src/types/http';
import { DEFAULT_SETTINGS, type AuthConfig, type GrpcConfig, type Collection, type OAuth2Token, type SavedRequest } from '../src/types/workspace';

export interface LoadedCollection {
  name: string;
  rootId: string;
  collections: Collection[];
  requests: SavedRequest[];
  variables: Array<{ key: string; value: string }>;
  warnings: string[];
}

/** Postman v2.x JSON → the app's collection/request model (folder keys become ids). */
export function loadCollection(text: string): LoadedCollection {
  const parsed = parsePostmanCollection(text);
  const collections: Collection[] = parsed.folders.map((f, i) => ({
    id: f.key,
    parentId: f.parentKey,
    name: f.name,
    sortOrder: i,
    createdAt: 0,
    updatedAt: 0,
    ...(f.auth ? { auth: f.auth } : {}),
  }));
  const requests: SavedRequest[] = parsed.requests.map((r, i) => ({
    id: `r${i + 1}`,
    collectionId: r.parentKey,
    name: r.name,
    sortOrder: i,
    request: r.request,
    createdAt: 0,
    updatedAt: 0,
  }));
  return { name: parsed.name, rootId: 'root', collections, requests, variables: parsed.variables, warnings: parsed.warnings };
}

/** Folder id for "Name" or "Parent/Child" (case-insensitive); null when nothing matches. */
export function findFolder(c: LoadedCollection, path: string): string | null {
  const parts = path.split('/').map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) return null;
  const childrenOf = (id: string) => c.collections.filter((f) => f.parentId === id);
  const matchPath = (id: string, rest: string[]): string | null => {
    for (const child of childrenOf(id)) {
      if (child.name.toLowerCase() !== rest[0]) continue;
      if (rest.length === 1) return child.id;
      const hit = matchPath(child.id, rest.slice(1));
      if (hit) return hit;
    }
    return null;
  };
  if (parts.length > 1) return matchPath(c.rootId, parts);
  // A single name may be a folder at any depth (first match in tree order).
  const queue = [c.rootId];
  while (queue.length) {
    const id = queue.shift() as string;
    for (const child of childrenOf(id)) {
      if (child.name.toLowerCase() === parts[0]) return child.id;
      queue.push(child.id);
    }
  }
  return null;
}

export type VariableSource = { label: string; values: Array<{ key: string; value: string; enabled?: boolean; isSecret?: boolean }> };

/** Later sources win: collection variables < environment file < PIGEON_VAR_* < --var. */
export function buildCliScope(sources: VariableSource[]): Map<string, ResolvedVariable> {
  const scope = new Map<string, ResolvedVariable>();
  for (const src of sources) {
    for (const v of src.values) {
      const name = v.key.trim();
      if (name && v.enabled !== false) scope.set(name, { name, value: v.value, source: src.label, isSecret: !!v.isSecret });
    }
  }
  return scope;
}

export interface RunDeps {
  send(p: PreparedRequest): Promise<HttpResponsePayload>;
  sleep(ms: number): Promise<void>;
  /** gRPC calls (requests with protocol "grpc"). */
  grpc?(p: GrpcCallPayload): Promise<GrpcCallResult>;
  /** Reads .proto files for gRPC-Web requests that reference paths. */
  readFile?(path: string): Promise<string>;
}

export interface CliRunOptions {
  delayMs: number;
  bail: boolean;
  timeoutMs?: number;
  insecure: boolean;
  caFiles?: string[];
  cert?: string;
  key?: string;
  /** Passes over the requests (default 1). */
  iterations?: number;
  /** One row per iteration; values override the other variables. */
  data?: RunData | null;
  /** Keep cookies between requests of the run (default true). */
  cookies?: boolean;
}

/** .proto sources for gRPC-Web: saved contents, else the files the request points at. */
async function protoSourcesFor(cfg: GrpcConfig, deps: Pick<RunDeps, 'readFile'>): Promise<Array<{ name: string; content: string }>> {
  if (cfg.protoSources?.length) return cfg.protoSources;
  if (cfg.protoFiles?.length && deps.readFile) return Promise.all(cfg.protoFiles.map(async (p) => ({ name: p, content: await (deps.readFile as (x: string) => Promise<string>)(p) })));
  return [];
}

function errorText(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  const code = e && typeof e === 'object' && 'code' in e ? (e as { code: unknown }).code : undefined;
  return typeof code === 'string' ? `${code}: ${message}` : message;
}

/**
 * Runs the requests under `rootId` in tree order. Captured values go into `scope`, so a login
 * request can feed the ones after it. `onStep` is called after every request.
 */
export async function runCollectionCli(
  c: LoadedCollection,
  rootId: string,
  scope: Map<string, ResolvedVariable>,
  opts: CliRunOptions,
  deps: RunDeps,
  onStep?: (step: RunStep, index: number, total: number) => void,
): Promise<{ steps: RunStep[]; durationMs: number }> {
  const items = requestsInRunOrder(c.collections, c.requests, rootId);
  const certificates = {
    caFiles: opts.caFiles ?? [],
    clients: opts.cert ? [{ id: 'cli', host: '*', certFile: opts.cert, keyFile: opts.key ?? opts.cert, enabled: true }] : [],
  };
  const settings = { ...DEFAULT_SETTINGS, certificates, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}), ...(opts.insecure ? { verifySsl: false } : {}) };
  const tokens = new Map<string, OAuth2Token>();
  const planned = plannedSteps(items, Math.max(1, opts.iterations ?? 1));
  const steps: RunStep[] = planned.map(({ item: _item, ...step }) => step);

  const oauthToken = async (auth: AuthConfig, vars: ReadonlyMap<string, ResolvedVariable>): Promise<OAuth2Token | null> => {
    if (auth.type !== 'oauth2' || !auth.oauth2) return null;
    const cfg = resolveOAuth2(auth.oauth2, (s) => resolveString(s, vars));
    if (cfg.grantType !== 'client_credentials') {
      throw Object.assign(new Error('OAuth 2.0 authorization code needs a browser sign-in; use client credentials or a bearer token variable in CI'), { code: 'OAUTH2_INTERACTIVE' });
    }
    const key = oauth2CacheKey(cfg);
    const cached = tokens.get(key);
    if (cached && !isTokenExpired(cached)) return cached;
    if (!cfg.tokenUrl) throw Object.assign(new Error('OAuth 2.0 token URL is empty'), { code: 'OAUTH2_CONFIG' });
    const tr = buildTokenRequest(cfg, { type: 'client_credentials' });
    const res = await deps.send({ method: 'POST', url: cfg.tokenUrl, headers: tr.headers, body: tr.body, timeoutMs: settings.timeoutMs, followRedirects: true, verifySsl: settings.verifySsl, tls: tlsFor(cfg.tokenUrl, settings.certificates), unresolved: [] });
    let token: OAuth2Token;
    try {
      token = parseTokenResponse(res.isBase64 ? '' : res.body, res.status);
    } catch (e) {
      throw Object.assign(new Error(e instanceof Error ? e.message : String(e)), { code: 'OAUTH2_TOKEN' });
    }
    tokens.set(key, token);
    return token;
  };

  // In-memory jar for this run: a login's session cookie reaches the requests after it.
  let jar: StoredCookie[] = [];
  const cookieJar = { get: () => jar, set: (c: StoredCookie[]) => (jar = c) };
  const sendOne = (p: PreparedRequest) => sendWithDigest(p, deps.send);
  const send = (p: PreparedRequest) =>
    opts.cookies === false ? sendOne(p) : sendWithCookies(p, { jar: cookieJar, send: sendOne, tlsFor: (url) => tlsFor(url, settings.certificates) }).then((r) => r.response);

  const started = Date.now();
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const item = items[planned[i].item];
    step.status = 'running';
    let def = toEditableRequest(item.request.request);
    const inherited = resolveInheritedAuth(c.collections, item.request.collectionId);
    // Captures write to `scope`; the data row is laid over it for this step only.
    let stepScope: ReadonlyMap<string, ResolvedVariable> = withDataRow(scope, opts.data, (step.iteration ?? 1) - 1);
    try {
      if (hasPreRequestScript(def)) {
        // In the CLI the environment is the run's variable set: pm.environment / pm.globals writes last for the run.
        const values = Object.fromEntries([...scope.values()].map((v) => [v.name, v.value]));
        const pre = await applyPreRequestScript(def, {
          scope: stepScope,
          environment: { name: 'run', values },
          globals: {},
          info: { requestName: item.request.name, iteration: (step.iteration ?? 1) - 1 },
        });
        step.logs = pre.output?.logs.map((l) => (l.level === 'log' ? l.text : `[${l.level}] ${l.text}`));
        if (pre.output?.error) throw Object.assign(new Error(pre.output.error.split('\n')[0]), { code: 'PRE_REQUEST_SCRIPT' });
        if (pre.output) {
          for (const [name, value] of [...Object.entries(pre.output.globalsSet), ...Object.entries(pre.output.environmentSet)]) scope.set(name, { name, value, source: 'script', isSecret: false });
          for (const name of [...pre.output.environmentUnset, ...pre.output.globalsUnset]) scope.delete(name);
        }
        def = pre.request;
        stepScope = pre.scope;
      }
      const effective = def.auth.type === 'inherit' ? (inherited?.auth ?? def.auth) : def.auth;
      const token = await oauthToken(effective, stepScope);
      const isGrpc = def.protocol === 'grpc';
      const prepared = prepareRequest(isGrpc ? { ...def, method: 'POST', bodyMode: 'json' } : def, stepScope, settings, inherited?.auth, token);
      step.url = prepared.url;
      let res: HttpResponsePayload;
      if (isGrpc) {
        const cfg = def.grpc ?? { service: '', method: '' };
        if (cfg.transport === 'grpc-web') {
          res = grpcResponse(await invokeGrpcWeb(prepared, cfg, protobufjsCodec(await protoSourcesFor(cfg, deps)), send), cfg);
        } else {
          if (!deps.grpc) throw Object.assign(new Error('gRPC is not available here'), { code: 'GRPC_UNSUPPORTED' });
          res = grpcResponse(await deps.grpc(grpcPayload(`cli-${i}`, prepared, cfg)), cfg);
        }
      } else res = await send(prepared);
      step.httpStatus = res.status;
      step.timeMs = res.timeMs;
      step.assertions = runAssertions(def.tests, res, (t) => resolveString(t, stepScope))?.results ?? [];
      step.captured = extractCaptures(def.captures ?? [], res).map((r) => {
        if (r.ok) scope.set(r.variable, { name: r.variable, value: r.value, source: 'capture', isSecret: false });
        return r.ok ? { ...r, environment: 'run' } : r;
      });
      step.status = stepStatus(true, step.assertions);
    } catch (e) {
      step.status = 'error';
      step.error = errorText(e);
    }
    onStep?.({ ...step }, i, steps.length);
    if (opts.bail && step.status !== 'passed') {
      for (let j = i + 1; j < steps.length; j++) steps[j].status = 'skipped';
      break;
    }
    if (opts.delayMs > 0 && i < steps.length - 1) await deps.sleep(opts.delayMs);
  }
  return { steps, durationMs: Date.now() - started };
}

/** Request by "Name" or "Folder/Sub/Name" (case-insensitive; first match in tree order). */
export function findRequest(c: LoadedCollection, path: string): SavedRequest | null {
  const parts = path.split('/').map((p) => p.trim()).filter(Boolean);
  const name = parts.pop()?.toLowerCase();
  if (!name) return null;
  const folderId = parts.length ? findFolder(c, parts.join('/')) : null;
  if (parts.length && !folderId) return null;
  const inScope = (r: SavedRequest) => !folderId || r.collectionId === folderId;
  return requestsInRunOrder(c.collections, c.requests, c.rootId).map((x) => x.request).find((r) => inScope(r) && r.name.toLowerCase() === name) ?? null;
}

/** Load-tests one request (variables and its pre-request script are evaluated per request). */
export async function loadTestCli(
  c: LoadedCollection,
  target: SavedRequest,
  scope: Map<string, ResolvedVariable>,
  options: LoadOptions,
  thresholds: Thresholds,
  opts: Pick<CliRunOptions, 'timeoutMs' | 'insecure' | 'caFiles' | 'cert' | 'key'>,
  send: (p: PreparedRequest) => Promise<HttpResponsePayload>,
  onProgress?: (s: LoadSnapshot) => void,
  grpcCall?: (p: GrpcCallPayload) => Promise<GrpcCallResult>,
): Promise<LoadResult> {
  const certificates = {
    caFiles: opts.caFiles ?? [],
    clients: opts.cert ? [{ id: 'cli', host: '*', certFile: opts.cert, keyFile: opts.key ?? opts.cert, enabled: true }] : [],
  };
  const settings = { ...DEFAULT_SETTINGS, certificates, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}), ...(opts.insecure ? { verifySsl: false } : {}) };
  const base = toEditableRequest(target.request);
  const inherited = resolveInheritedAuth(c.collections, target.collectionId);
  const effective = base.auth.type === 'inherit' ? (inherited?.auth ?? base.auth) : base.auth;
  if (effective.type === 'oauth2') throw Object.assign(new Error('OAuth 2.0 requests cannot be load-tested from the CLI yet; use a bearer token variable'), { code: 'OAUTH2_LOAD' });
  return runLoad(
    options,
    thresholds,
    async (index) => {
      let def = base;
      let stepScope: ReadonlyMap<string, ResolvedVariable> = scope;
      if (hasPreRequestScript(def)) {
        const values = Object.fromEntries([...scope.values()].map((v) => [v.name, v.value]));
        const pre = await applyPreRequestScript(def, { scope, environment: { name: 'run', values }, globals: {}, info: { requestName: target.name, iteration: index } });
        if (pre.output?.error) return { timeMs: 0, status: null, ok: false, error: `Pre-request script: ${pre.output.error.split('\n')[0]}` };
        def = pre.request;
        stepScope = pre.scope;
      }
      const isGrpc = def.protocol === 'grpc';
      const prepared = prepareRequest(isGrpc ? { ...def, method: 'POST', bodyMode: 'json' } : def, stepScope, settings, inherited?.auth, null);
      try {
        if (isGrpc) {
          if (!grpcCall) throw Object.assign(new Error('gRPC is not available here'), { code: 'GRPC_UNSUPPORTED' });
          const r = await grpcCall(grpcPayload(`load-${index}`, prepared, def.grpc ?? { service: '', method: '' }));
          const tests = runAssertions(def.tests, grpcResponse(r, def.grpc), (t) => resolveString(t, stepScope));
          return grpcOutcomeOf(r.code, r.codeName, r.timeMs, !tests || tests.failed === 0);
        }
        const res = await sendWithDigest(prepared, send);
        const tests = runAssertions(def.tests, res, (t) => resolveString(t, stepScope));
        return outcomeOf(res.status, res.timeMs, !tests || tests.failed === 0);
      } catch (e) {
        return { timeMs: 0, status: null, ok: false, error: errorText(e) };
      }
    },
    { onProgress },
  );
}
