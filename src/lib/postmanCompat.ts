import { defaultOAuth2 } from './oauth2';
import { HTTP_METHODS, type HttpMethod, type KeyValueRow } from '../types/http';
import type { AuthConfig, Collection, FormField, GrpcConfig, RequestDefinition, ResponseExample, SavedRequest } from '../types/workspace';
import { defaultAuth, emptyFormField, noAuth, sanitizeCaptures, sanitizeExamples, sanitizeGrpc, sanitizeTests } from './requestModel';
import { emptyRow, newRowId, parseParamsFromUrl } from './urlParams';

export const POSTMAN_SCHEMA_V21 = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

export class PostmanImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PostmanImportError';
  }
}

// ---------- Postman collection format (subset we read/write) ----------

interface PmKV {
  key?: string;
  value?: unknown;
  disabled?: boolean;
  type?: string;
}
interface PmUrl {
  raw?: string;
  protocol?: string;
  host?: string | string[];
  port?: string;
  path?: string | Array<string | { value?: string }>;
  query?: PmKV[];
  hash?: string;
}
interface PmAuth {
  type?: string;
  [k: string]: unknown;
}
interface PmFormItem extends PmKV {
  src?: string | string[];
  contentType?: string;
}
interface PmBody {
  mode?: string;
  raw?: string;
  urlencoded?: PmKV[];
  formdata?: PmFormItem[];
  graphql?: { query?: string; variables?: unknown };
  options?: { raw?: { language?: string } };
  disabled?: boolean;
}
interface PmRequest {
  method?: string;
  url?: string | PmUrl;
  header?: PmKV[] | string;
  body?: PmBody;
  auth?: PmAuth;
}
/**
 * Extension kept on exported request items so tests and captures survive a round trip and can be
 * run by the CLI. Postman ignores unknown keys.
 */
export const EXTENSION_KEY = 'x-pigeon';
/** Key used by exports made before the project was named Pigeon; still read on import. */
export const LEGACY_EXTENSION_KEY = 'x-api-client';
export interface PmExtension {
  tests?: unknown[];
  captures?: unknown[];
  /** gRPC requests (Postman v2.1 has no gRPC): protocol + target method. */
  protocol?: string;
  grpc?: unknown;
}

/** Saved example response ("Examples" in Postman). */
export interface PmResponse {
  name?: string;
  status?: string;
  code?: number;
  header?: PmKV[];
  body?: string;
  _postman_previewlanguage?: string;
}

export interface PmItem {
  name?: string;
  item?: PmItem[];
  request?: PmRequest | string;
  response?: PmResponse[];
  auth?: PmAuth;
  event?: PmEvent[];
  [EXTENSION_KEY]?: PmExtension;
  [LEGACY_EXTENSION_KEY]?: PmExtension;
}
/** Postman scripts: `prerequest` runs before sending, `test` after the response. */
export interface PmEvent {
  listen?: string;
  script?: { type?: string; exec?: string[] | string; disabled?: boolean };
  disabled?: boolean;
}
export interface PmCollection {
  info: { _postman_id?: string; name?: string; schema?: string };
  item: PmItem[];
  auth?: PmAuth;
  event?: PmEvent[];
  variable?: PmKV[];
}

// ---------- import ----------

export interface ImportedFolder {
  key: string;
  parentKey: string | null;
  name: string;
  /** Auth defined on the Postman collection/folder (requests inherit it). */
  auth?: AuthConfig;
}
export interface ImportedRequest {
  parentKey: string;
  name: string;
  request: RequestDefinition;
}
export interface PostmanImport {
  name: string;
  /** First entry is the collection itself (parentKey null). Parents always precede children. */
  folders: ImportedFolder[];
  requests: ImportedRequest[];
  variables: Array<{ key: string; value: string }>;
  warnings: string[];
}

const s = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

/** v2.1 stores auth params as [{key, value}], v2.0 as a plain object. */
function authParams(auth: PmAuth, type: string): Record<string, string> {
  const raw = auth[type];
  if (Array.isArray(raw)) return Object.fromEntries((raw as PmKV[]).map((p) => [s(p.key), s(p.value)]));
  if (raw && typeof raw === 'object') return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, s(v)]));
  return {};
}

/** Missing auth → "inherit" (Postman's default); `noauth` → explicit none. */
function convertAuth(auth: PmAuth | undefined, where: string, warnings: string[]): AuthConfig {
  if (!auth || !auth.type || auth.type === 'inherit') return defaultAuth();
  const out = noAuth();
  switch (auth.type) {
    case 'noauth':
      return out;
    case 'bearer':
      return { ...out, type: 'bearer', token: authParams(auth, 'bearer').token ?? '' };
    case 'basic': {
      const p = authParams(auth, 'basic');
      return { ...out, type: 'basic', username: p.username ?? '', password: p.password ?? '' };
    }
    case 'digest': {
      const p = authParams(auth, 'digest');
      return { ...out, type: 'digest', username: p.username ?? '', password: p.password ?? '' };
    }
    case 'awsv4': {
      const p = authParams(auth, 'awsv4');
      return {
        ...out,
        type: 'awsv4',
        aws: { accessKey: p.accessKey ?? '', secretKey: p.secretKey ?? '', sessionToken: p.sessionToken ?? '', region: p.region || 'us-east-1', service: p.service ?? '' },
      };
    }
    case 'apikey': {
      const p = authParams(auth, 'apikey');
      return { ...out, type: 'apikey', apiKeyName: p.key ?? '', apiKeyValue: p.value ?? '', apiKeyIn: p.in === 'query' ? 'query' : 'header' };
    }
    case 'oauth2': {
      const p = authParams(auth, 'oauth2');
      const grant = p.grant_type ?? 'authorization_code';
      if (grant !== 'authorization_code' && grant !== 'authorization_code_with_pkce' && grant !== 'client_credentials') {
        warnings.push(`${where}: OAuth 2.0 grant "${grant}" is not supported and was skipped`);
        return out;
      }
      return {
        ...out,
        type: 'oauth2',
        oauth2: {
          ...defaultOAuth2(),
          grantType: grant === 'client_credentials' ? 'client_credentials' : 'authorization_code',
          authUrl: p.authUrl ?? '',
          tokenUrl: p.accessTokenUrl ?? '',
          clientId: p.clientId ?? '',
          clientSecret: p.clientSecret ?? '',
          scope: p.scope ?? '',
          audience: p.audience ?? '',
          usePkce: grant === 'authorization_code_with_pkce',
          clientAuth: p.client_authentication === 'header' ? 'header' : 'body',
        },
      };
    }
    default:
      warnings.push(`${where}: "${auth.type}" auth is not supported and was skipped`);
      return out;
  }
}

function urlToString(url: string | PmUrl | undefined): string {
  if (!url) return '';
  if (typeof url === 'string') return url;
  if (url.raw) return url.raw;
  const host = Array.isArray(url.host) ? url.host.join('.') : s(url.host);
  const path = Array.isArray(url.path) ? url.path.map((p) => (typeof p === 'string' ? p : s(p.value))).join('/') : s(url.path);
  const query = (url.query ?? []).filter((q) => !q.disabled).map((q) => (q.value === undefined || q.value === null ? s(q.key) : `${s(q.key)}=${s(q.value)}`));
  return `${url.protocol ? `${url.protocol}://` : ''}${host}${url.port ? `:${url.port}` : ''}${path ? `/${path}` : ''}${
    query.length ? `?${query.join('&')}` : ''
  }${url.hash ? `#${url.hash}` : ''}`;
}

function row(key: string, value: string, enabled = true): KeyValueRow {
  return { id: newRowId(), key, value, enabled };
}

function convertRequest(item: PmItem, warnings: string[]): RequestDefinition {
  const name = s(item.name) || 'Untitled';
  const req: PmRequest = typeof item.request === 'string' ? { url: item.request } : (item.request ?? {});
  const method = s(req.method || 'GET').toUpperCase();
  if (!HTTP_METHODS.includes(method as HttpMethod)) warnings.push(`${name}: method ${method} is not supported; imported as GET`);
  const url = urlToString(req.url);

  // Params: keep disabled query params from the structured form; enabled ones come from the URL.
  const params = parseParamsFromUrl(url);
  if (req.url && typeof req.url === 'object') {
    for (const q of req.url.query ?? []) if (q.disabled) params.push(row(s(q.key), s(q.value), false));
  }

  const headers: KeyValueRow[] = Array.isArray(req.header) ? req.header.map((h) => row(s(h.key), s(h.value), !h.disabled)) : [];
  const hasHeader = (n: string) => headers.some((h) => h.key.toLowerCase() === n);

  let bodyMode: RequestDefinition['bodyMode'] = 'none';
  let body = '';
  let formFields: FormField[] | undefined;
  let graphql: RequestDefinition['graphql'];
  const b = req.body;
  if (b && !b.disabled) {
    switch (b.mode) {
      case 'raw': {
        body = s(b.raw);
        const lang = b.options?.raw?.language;
        const ct = headers.find((h) => h.key.toLowerCase() === 'content-type')?.value ?? '';
        bodyMode = lang === 'json' || /json/i.test(ct) ? 'json' : body ? 'text' : 'none';
        break;
      }
      case 'urlencoded':
        formFields = (b.urlencoded ?? []).map((p) => ({ ...emptyFormField(), key: s(p.key), value: s(p.value), enabled: !p.disabled }));
        bodyMode = 'urlencoded';
        if (!hasHeader('content-type')) headers.push(row('Content-Type', 'application/x-www-form-urlencoded'));
        break;
      case 'formdata':
        formFields = (b.formdata ?? []).map((p) => {
          if (p.type === 'file') {
            const src = Array.isArray(p.src) ? p.src[0] : p.src;
            return {
              ...emptyFormField(),
              key: s(p.key),
              enabled: !p.disabled,
              type: 'file' as const,
              ...(src ? { filePath: s(src), fileName: s(src).split(/[\\/]/).pop() } : {}),
              ...(p.contentType ? { contentType: p.contentType } : {}),
            };
          }
          return { ...emptyFormField(), key: s(p.key), value: s(p.value), enabled: !p.disabled };
        });
        bodyMode = 'form';
        break;
      case 'graphql': {
        const v = b.graphql?.variables;
        graphql = { query: s(b.graphql?.query), variables: typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v, null, 2) };
        bodyMode = 'graphql';
        if (!hasHeader('content-type')) headers.push(row('Content-Type', 'application/json'));
        break;
      }
      case 'file':
        warnings.push(`${name}: ${b.mode} bodies are not supported; body skipped`);
        break;
      default:
        break;
    }
  }

  return {
    method: HTTP_METHODS.includes(method as HttpMethod) ? (method as HttpMethod) : 'GET',
    url,
    params: [...params, emptyRow()],
    headers: [...headers, emptyRow()],
    bodyMode,
    body,
    ...(formFields ? { formFields: [...formFields, emptyFormField()] } : {}),
    ...(graphql ? { graphql } : {}),
    auth: convertAuth(req.auth, name, warnings),
    tests: [],
  };
}

function scriptOf(events: PmEvent[] | undefined, listen: string): string {
  if (!Array.isArray(events)) return '';
  return events
    .filter((e) => e && e.listen === listen && !e.disabled && !e.script?.disabled)
    .map((e) => (Array.isArray(e.script?.exec) ? e.script.exec.map((l) => s(l)).join('\n') : s(e.script?.exec)))
    .filter((code) => code.trim())
    .join('\n');
}

/** Collection/folder scripts and test scripts are not run; say so instead of dropping them silently. */
function scriptWarnings(events: PmEvent[] | undefined, where: string, warnings: string[], level: 'item' | 'folder') {
  if (scriptOf(events, 'test')) warnings.push(`${where}: test scripts are not run; use the Tests tab (assertions) instead`);
  if (level === 'folder' && scriptOf(events, 'prerequest')) warnings.push(`${where}: collection/folder pre-request scripts are not run; only request-level scripts are`);
}

export function parsePostmanCollection(text: string): PostmanImport {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new PostmanImportError('File is not valid JSON');
  }
  const c = doc as Partial<PmCollection>;
  if (!c || typeof c !== 'object' || !c.info || !Array.isArray(c.item)) {
    throw new PostmanImportError('Not a Postman collection (missing info or item)');
  }
  const schema = s(c.info.schema);
  if (!/collection\/v2\.[01]\.\d/.test(schema)) {
    throw new PostmanImportError(schema ? `Unsupported schema: ${schema} (v2.0 or v2.1 required)` : 'Missing info.schema (v2.0 or v2.1 required)');
  }

  const warnings: string[] = [];
  const rootName = s(c.info.name) || 'Imported Collection';
  const rootAuth = convertAuth(c.auth, rootName, warnings);
  scriptWarnings(c.event, rootName, warnings, 'folder');
  const folders: ImportedFolder[] = [{ key: 'root', parentKey: null, name: rootName, ...(rootAuth.type !== 'inherit' ? { auth: rootAuth } : {}) }];
  const requests: ImportedRequest[] = [];
  let seq = 0;

  const walk = (items: PmItem[], parentKey: string) => {
    for (const it of items) {
      if (Array.isArray(it.item)) {
        const key = `f${++seq}`;
        const auth = convertAuth(it.auth, s(it.name), warnings);
        scriptWarnings(it.event, s(it.name) || 'Folder', warnings, 'folder');
        folders.push({ key, parentKey, name: s(it.name) || 'Folder', ...(auth.type !== 'inherit' ? { auth } : {}) });
        walk(it.item, key);
      } else if (it.request !== undefined) {
        const request = convertRequest(it, warnings);
        if (Array.isArray(it.response) && it.response.length) {
          request.examples = sanitizeExamples(
            it.response.map((r, i) => ({
              name: s(r?.name) || `Example ${i + 1}`,
              status: r?.code,
              headers: Array.isArray(r?.header) ? r.header.filter((h) => !h.disabled).map((h) => ({ key: s(h.key), value: s(h.value) })) : [],
              body: s(r?.body),
            })),
          );
        }
        const pre = scriptOf(it.event, 'prerequest');
        if (pre) request.preRequestScript = pre;
        scriptWarnings(it.event, s(it.name) || 'Untitled', warnings, 'item');
        const ext = it[EXTENSION_KEY] ?? it[LEGACY_EXTENSION_KEY];
        if (ext && typeof ext === 'object') {
          request.tests = sanitizeTests(ext.tests);
          request.captures = sanitizeCaptures(ext.captures);
          if (ext.protocol === 'grpc' && ext.grpc && typeof ext.grpc === 'object') {
            request.protocol = 'grpc';
            request.grpc = sanitizeGrpc(ext.grpc as Partial<GrpcConfig>);
            request.bodyMode = 'json';
          }
        }
        requests.push({ parentKey, name: s(it.name) || 'Untitled', request });
      }
    }
  };
  walk(c.item, 'root');

  const variables = (c.variable ?? []).filter((v) => s(v.key) && !v.disabled).map((v) => ({ key: s(v.key), value: s(v.value) }));
  return { name: folders[0].name, folders, requests, variables, warnings };
}

// ---------- export ----------

function urlToPostman(def: RequestDefinition): PmUrl {
  const raw = def.url;
  const noHash = raw.split('#')[0];
  const [beforeQuery] = noHash.split('?');
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(beforeQuery);
  const rest = m ? m[2] : beforeQuery;
  const slash = rest.indexOf('/');
  let hostPort = slash >= 0 ? rest.slice(0, slash) : rest;
  const path = slash >= 0 ? rest.slice(slash + 1).split('/').filter((p) => p !== '') : [];
  let port: string | undefined;
  const pm = /^(.*):(\d+)$/.exec(hostPort);
  if (pm && !hostPort.includes('{{')) {
    hostPort = pm[1];
    port = pm[2];
  }
  const query = def.params
    .filter((p) => p.key !== '' || p.value !== '')
    .map((p) => ({ key: p.key, value: p.value, ...(p.enabled ? {} : { disabled: true }) }));
  return {
    raw,
    ...(m ? { protocol: m[1] } : {}),
    host: hostPort.includes('{{') ? [hostPort] : hostPort.split('.').filter(Boolean),
    ...(port ? { port } : {}),
    path,
    ...(query.length ? { query } : {}),
  };
}

function authToPostman(a: AuthConfig | undefined): PmAuth | undefined {
  const kv = (key: string, value: string) => ({ key, value, type: 'string' });
  switch (a?.type) {
    case undefined:
    case 'inherit':
      return undefined;
    case 'none':
      return { type: 'noauth' };
    case 'bearer':
      return { type: 'bearer', bearer: [kv('token', a.token)] };
    case 'basic':
      return { type: 'basic', basic: [kv('username', a.username), kv('password', a.password)] };
    case 'digest':
      return { type: 'digest', digest: [kv('username', a.username), kv('password', a.password)] };
    case 'awsv4': {
      const w = a.aws;
      return {
        type: 'awsv4',
        awsv4: [kv('accessKey', w?.accessKey ?? ''), kv('secretKey', w?.secretKey ?? ''), kv('region', w?.region ?? ''), kv('service', w?.service ?? ''), kv('sessionToken', w?.sessionToken ?? '')],
      };
    }
    case 'apikey':
      return { type: 'apikey', apikey: [kv('key', a.apiKeyName), kv('value', a.apiKeyValue), kv('in', a.apiKeyIn)] };
    case 'oauth2': {
      const o = a.oauth2 ?? defaultOAuth2();
      const grant = o.grantType === 'client_credentials' ? 'client_credentials' : o.usePkce ? 'authorization_code_with_pkce' : 'authorization_code';
      return {
        type: 'oauth2',
        oauth2: [
          kv('grant_type', grant),
          kv('authUrl', o.authUrl),
          kv('accessTokenUrl', o.tokenUrl),
          kv('clientId', o.clientId),
          kv('clientSecret', o.clientSecret),
          kv('scope', o.scope),
          kv('client_authentication', o.clientAuth),
          kv('addTokenTo', 'header'),
        ],
      };
    }
    default:
      return undefined;
  }
}

const REASONS: Record<number, string> = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 422: 'Unprocessable Entity', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable' };

function exampleToPostman(e: ResponseExample): PmResponse {
  const ct = e.headers.find((h) => h.key.toLowerCase() === 'content-type')?.value ?? '';
  return {
    name: e.name,
    status: REASONS[e.status] ?? '',
    code: e.status,
    _postman_previewlanguage: /json/i.test(ct) ? 'json' : /html/i.test(ct) ? 'html' : /xml/i.test(ct) ? 'xml' : 'text',
    header: e.headers.map((h) => ({ key: h.key, value: h.value })),
    body: e.body,
  };
}

function requestToPostman(r: SavedRequest): PmItem {
  const d = r.request;
  const header = d.headers.filter((h) => h.key !== '' || h.value !== '').map((h) => ({ key: h.key, value: h.value, ...(h.enabled ? {} : { disabled: true }) }));
  const fields = (d.formFields ?? []).filter((f) => f.key !== '' || f.value !== '' || f.fileName);
  const body: PmBody | undefined =
    d.bodyMode === 'none'
      ? undefined
      : d.bodyMode === 'urlencoded'
        ? { mode: 'urlencoded', urlencoded: fields.map((f) => ({ key: f.key, value: f.value, ...(f.enabled ? {} : { disabled: true }) })) }
        : d.bodyMode === 'graphql'
          ? { mode: 'graphql', graphql: { query: d.graphql?.query ?? '', variables: d.graphql?.variables ?? '' } }
        : d.bodyMode === 'form'
          ? {
              mode: 'formdata',
              formdata: fields.map((f) =>
                f.type === 'file'
                  ? { key: f.key, type: 'file', src: f.filePath ?? f.fileName ?? '', ...(f.enabled ? {} : { disabled: true }) }
                  : { key: f.key, value: f.value, type: 'text', ...(f.enabled ? {} : { disabled: true }) },
              ),
            }
          : { mode: 'raw', raw: d.body, options: { raw: { language: d.bodyMode === 'json' ? 'json' : 'text' } } };
  const auth = authToPostman(d.auth);
  const tests = d.tests ?? [];
  const captures = d.captures ?? [];
  const ext: PmExtension = {
    ...(tests.length ? { tests } : {}),
    ...(captures.length ? { captures } : {}),
    ...(d.protocol === 'grpc' ? { protocol: 'grpc', grpc: d.grpc ?? { service: '', method: '' } } : {}),
  };
  const examples = d.examples ?? [];
  return {
    name: r.name,
    request: { method: d.method, header, ...(body ? { body } : {}), url: urlToPostman(d), ...(auth ? { auth } : {}) },
    ...(examples.length ? { response: examples.map(exampleToPostman) } : {}),
    ...(d.preRequestScript?.trim() ? { event: [{ listen: 'prerequest', script: { type: 'text/javascript', exec: d.preRequestScript.split('\n') } }] } : {}),
    ...(Object.keys(ext).length ? { [EXTENSION_KEY]: ext } : {}),
  };
}

/** Postman v2.1 document for one top-level collection (folders become nested items). */
export function exportPostmanCollection(
  rootId: string,
  collections: Collection[],
  requests: SavedRequest[],
  postmanId: string,
): PmCollection {
  const root = collections.find((c) => c.id === rootId);
  if (!root) throw new Error(`Collection not found: ${rootId}`);
  const order = <T extends { sortOrder: number; createdAt: number }>(a: T, b: T) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt;
  const build = (parentId: string, seen: Set<string>): PmItem[] => [
    ...collections
      .filter((c) => c.parentId === parentId && !seen.has(c.id))
      .sort(order)
      .map((f) => {
        const auth = authToPostman(f.auth);
        return { name: f.name, ...(auth ? { auth } : {}), item: build(f.id, new Set([...seen, f.id])) };
      }),
    ...requests.filter((r) => r.collectionId === parentId).sort(order).map(requestToPostman),
  ];
  const rootAuth = authToPostman(root.auth);
  return {
    info: { _postman_id: postmanId, name: root.name, schema: POSTMAN_SCHEMA_V21 },
    ...(rootAuth ? { auth: rootAuth } : {}),
    item: build(root.id, new Set([root.id])),
  };
}
