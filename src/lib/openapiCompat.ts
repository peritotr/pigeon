import type { HttpMethod, KeyValueRow } from '../types/http';
import type { AuthConfig, FormField, RequestDefinition, ResponseExample } from '../types/workspace';
import { defaultOAuth2 } from './oauth2';
import type { ImportedFolder, ImportedRequest, PostmanImport } from './postmanCompat';
import { defaultAuth, emptyFormField, noAuth } from './requestModel';
import { buildUrlWithParams, emptyRow, newRowId } from './urlParams';

/**
 * OpenAPI 3.0 / 3.1 and Swagger 2.0 → the same shape as a parsed Postman collection, so it is
 * materialised by the existing import path. Operations are grouped into one folder per (first) tag;
 * `{{baseUrl}}`, path parameters and credentials become variables of a new environment.
 */

export class OpenApiImportError extends Error {}

type Obj = Record<string, unknown>;

const METHODS: HttpMethod[] = ['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH'];
const MAX_EXAMPLE_DEPTH = 6;

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

/** True for documents that look like OpenAPI/Swagger (used to route a dropped file). */
export function looksLikeOpenApi(doc: unknown): boolean {
  return isObj(doc) && (typeof doc.openapi === 'string' || doc.swagger === '2.0') && isObj(doc.paths);
}

/** JSON first; YAML (loaded on demand) for anything else. */
export async function parseSpecText(text: string): Promise<unknown> {
  const trimmed = text.trim();
  if (!trimmed) throw new OpenApiImportError('The file is empty');
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed);
    } catch (e) {
      throw new OpenApiImportError(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const { parse } = await import('yaml');
  try {
    return parse(trimmed, { maxAliasCount: 100 });
  } catch (e) {
    throw new OpenApiImportError(`Invalid YAML: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
  }
}

class Context {
  readonly warnings: string[] = [];
  private readonly vars = new Map<string, string>();
  constructor(readonly doc: Obj) {}

  warn(message: string) {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  variable(key: string, value = '') {
    const existing = this.vars.get(key);
    if (existing === undefined || (existing === '' && value !== '')) this.vars.set(key, value);
  }

  variables() {
    return [...this.vars].map(([key, value]) => ({ key, value }));
  }

  /** Follows local `#/…` references; external ones are reported and replaced by {}. */
  deref(v: unknown, seen: Set<string> = new Set()): Obj {
    if (!isObj(v)) return {};
    const ref = v.$ref;
    if (typeof ref !== 'string') return v;
    if (!ref.startsWith('#/')) {
      this.warn(`External reference ${ref} is not supported`);
      return {};
    }
    if (seen.has(ref)) return {};
    let target: unknown = this.doc;
    for (const part of ref.slice(2).split('/')) {
      const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
      target = isObj(target) ? target[key] : undefined;
    }
    if (target === undefined) {
      this.warn(`Unresolved reference ${ref}`);
      return {};
    }
    return this.deref(target, new Set(seen).add(ref));
  }
}

// ---------- examples ----------

/** Example value for a schema: explicit example/default/enum first, else a placeholder by type. */
function exampleFor(ctx: Context, schemaIn: unknown, depth = 0, seen: Set<unknown> = new Set()): unknown {
  const schema = ctx.deref(schemaIn);
  if (seen.has(schema) || depth > MAX_EXAMPLE_DEPTH) return undefined;
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  const next = new Set(seen).add(schema);
  for (const key of ['allOf', 'oneOf', 'anyOf'] as const) {
    const list = schema[key];
    if (!Array.isArray(list) || !list.length) continue;
    if (key !== 'allOf') return exampleFor(ctx, list[0], depth + 1, next);
    const merged: Obj = {};
    for (const part of list) {
      const v = exampleFor(ctx, part, depth + 1, next);
      if (isObj(v)) Object.assign(merged, v);
    }
    return merged;
  }
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
  if (type === 'object' || isObj(schema.properties)) {
    const out: Obj = {};
    for (const [k, v] of Object.entries(isObj(schema.properties) ? schema.properties : {})) {
      const prop = ctx.deref(v);
      if (prop.readOnly === true) continue;
      out[k] = exampleFor(ctx, v, depth + 1, next) ?? null;
    }
    return out;
  }
  if (type === 'array') {
    const item = exampleFor(ctx, schema.items, depth + 1, next);
    return item === undefined ? [] : [item];
  }
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'boolean') return true;
  if (type === 'string') {
    switch (schema.format) {
      case 'date-time':
        return '2026-01-01T00:00:00Z';
      case 'date':
        return '2026-01-01';
      case 'email':
        return 'user@example.com';
      case 'uuid':
        return '00000000-0000-0000-0000-000000000000';
      case 'uri':
      case 'url':
        return 'https://example.com';
      default:
        return 'string';
    }
  }
  return undefined;
}

/** Example from a parameter/media object: example → examples[first].value → schema. */
function mediaExample(ctx: Context, media: Obj): unknown {
  if (media.example !== undefined) return media.example;
  if (isObj(media.examples)) {
    const first = Object.values(media.examples)[0];
    const ex = ctx.deref(first);
    if ('value' in ex) return ex.value;
  }
  return exampleFor(ctx, media.schema ?? media);
}

const asText = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));

// ---------- servers ----------

function baseUrlOf(ctx: Context, doc: Obj): string {
  if (doc.swagger === '2.0') {
    const host = str(doc.host);
    const basePath = str(doc.basePath).replace(/\/$/, '');
    const scheme = Array.isArray(doc.schemes) && doc.schemes.length ? str(doc.schemes.includes('https') ? 'https' : doc.schemes[0]) : 'https';
    if (!host) {
      ctx.warn('No host in the Swagger document; set {{baseUrl}} in the new environment');
      return basePath;
    }
    return `${scheme}://${host}${basePath}`;
  }
  const servers = Array.isArray(doc.servers) ? doc.servers.filter(isObj) : [];
  const server = servers[0];
  if (!server) {
    ctx.warn('No servers in the OpenAPI document; set {{baseUrl}} in the new environment');
    return '';
  }
  let url = str(server.url);
  if (isObj(server.variables)) {
    for (const [name, v] of Object.entries(server.variables)) {
      url = url.split(`{${name}}`).join(str(isObj(v) ? v.default : ''));
    }
  }
  if (servers.length > 1) ctx.warn(`${servers.length} servers listed; {{baseUrl}} uses the first (${url})`);
  if (url.startsWith('/')) ctx.warn(`Server URL "${url}" is relative; prefix {{baseUrl}} with the API host`);
  return url.replace(/\/$/, '');
}

// ---------- security ----------

/** Security requirement list → auth (first scheme we can express). */
function authFor(ctx: Context, requirements: unknown, where: string): AuthConfig | null {
  if (!Array.isArray(requirements)) return null;
  if (requirements.length === 0 || requirements.every((r) => isObj(r) && Object.keys(r).length === 0)) return noAuth();
  const schemes = ctx.doc.swagger === '2.0' ? ctx.doc.securityDefinitions : isObj(ctx.doc.components) ? ctx.doc.components.securitySchemes : undefined;
  const skipped: string[] = [];
  for (const req of requirements) {
    if (!isObj(req)) continue;
    for (const [name, scopes] of Object.entries(req)) {
      const scheme = ctx.deref(isObj(schemes) ? schemes[name] : undefined);
      const auth = schemeToAuth(ctx, scheme, Array.isArray(scopes) ? scopes.map(str) : []);
      if (auth) {
        if (Object.keys(req).length > 1) ctx.warn(`${where}: only "${name}" of a combined security requirement was imported`);
        return auth;
      }
      skipped.push(`${name} (${str(scheme.type) || 'unknown'}${scheme.in ? ` in ${str(scheme.in)}` : ''})`);
    }
  }
  ctx.warn(`${where}: security scheme ${skipped.join(', ')} is not supported; set auth manually`);
  return null;
}

function schemeToAuth(ctx: Context, scheme: Obj, scopes: string[]): AuthConfig | null {
  const type = str(scheme.type);
  const base = { ...defaultAuth() };
  if (type === 'http' && str(scheme.scheme).toLowerCase() === 'bearer') {
    ctx.variable('bearerToken');
    return { ...base, type: 'bearer', token: '{{bearerToken}}' };
  }
  if ((type === 'http' && str(scheme.scheme).toLowerCase() === 'basic') || type === 'basic') {
    ctx.variable('username');
    ctx.variable('password');
    return { ...base, type: 'basic', username: '{{username}}', password: '{{password}}' };
  }
  if (type === 'apiKey' && (scheme.in === 'header' || scheme.in === 'query')) {
    ctx.variable('apiKey');
    return { ...base, type: 'apikey', apiKeyName: str(scheme.name), apiKeyValue: '{{apiKey}}', apiKeyIn: scheme.in };
  }
  if (type === 'oauth2') {
    // OpenAPI 3: flows.{authorizationCode,clientCredentials}; Swagger 2: flow = accessCode | application.
    const flows = isObj(scheme.flows) ? scheme.flows : null;
    const code = flows ? ctx.deref(flows.authorizationCode) : scheme.flow === 'accessCode' ? scheme : null;
    const client = flows ? ctx.deref(flows.clientCredentials) : scheme.flow === 'application' ? scheme : null;
    const flow = code && Object.keys(code).length ? code : client && Object.keys(client).length ? client : null;
    if (!flow) return null;
    ctx.variable('clientId');
    ctx.variable('clientSecret');
    const oauth2 = {
      ...defaultOAuth2(),
      grantType: flow === code ? ('authorization_code' as const) : ('client_credentials' as const),
      authUrl: str(flow.authorizationUrl),
      tokenUrl: str(flow.tokenUrl),
      clientId: '{{clientId}}',
      clientSecret: '{{clientSecret}}',
      scope: scopes.join(' '),
    };
    return { ...base, type: 'oauth2', oauth2 };
  }
  return null;
}

// ---------- operations ----------

interface Param {
  name: string;
  in: string;
  required: boolean;
  value: string;
  description: string;
}

function collectParams(ctx: Context, pathItem: Obj, op: Obj): Param[] {
  const byKey = new Map<string, Param>();
  for (const raw of [...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
    const p = ctx.deref(raw);
    const name = str(p.name);
    const loc = str(p.in);
    if (!name || !loc) continue;
    // Swagger 2 keeps type/default/enum/example on the parameter itself.
    const example = mediaExample(ctx, p.schema || ctx.doc.swagger !== '2.0' ? p : { schema: p });
    byKey.set(`${loc}:${name}`, { name, in: loc, required: p.required === true || loc === 'path', value: asText(example), description: str(p.description) });
  }
  return [...byKey.values()];
}

const row = (key: string, value: string, enabled = true): KeyValueRow => ({ id: newRowId(), key, value, enabled });

function formFieldsFrom(ctx: Context, schemaIn: unknown, fileParts: boolean): FormField[] {
  const schema = ctx.deref(schemaIn);
  return Object.entries(isObj(schema.properties) ? schema.properties : {}).map(([key, v]) => {
    const prop = ctx.deref(v);
    const isFile = fileParts && prop.type === 'string' && (prop.format === 'binary' || prop.format === 'base64');
    if (isFile) return { ...emptyFormField(), key, type: 'file' as const };
    return { ...emptyFormField(), key, value: asText(exampleFor(ctx, v)), enabled: true };
  });
}

interface BodyResult {
  bodyMode: RequestDefinition['bodyMode'];
  body: string;
  formFields?: FormField[];
  contentType?: string;
}

function pickContentType(types: string[]): string | undefined {
  return (
    types.find((t) => /^application\/(.+\+)?json/i.test(t)) ??
    types.find((t) => /x-www-form-urlencoded/i.test(t)) ??
    types.find((t) => /multipart\/form-data/i.test(t)) ??
    types.find((t) => /^(text\/|application\/xml)/i.test(t)) ??
    types[0]
  );
}

function bodyFromMedia(ctx: Context, contentType: string, media: Obj, where: string): BodyResult {
  if (/json/i.test(contentType)) {
    const ex = mediaExample(ctx, media);
    return { bodyMode: 'json', body: ex === undefined ? '' : typeof ex === 'string' ? ex : JSON.stringify(ex, null, 2), contentType };
  }
  if (/x-www-form-urlencoded/i.test(contentType)) return { bodyMode: 'urlencoded', body: '', formFields: formFieldsFrom(ctx, media.schema, false), contentType };
  if (/multipart\/form-data/i.test(contentType)) return { bodyMode: 'form', body: '', formFields: formFieldsFrom(ctx, media.schema, true) };
  if (/^text\/|xml/i.test(contentType)) return { bodyMode: 'text', body: asText(mediaExample(ctx, media)), contentType };
  ctx.warn(`${where}: ${contentType} request bodies are not supported; body skipped`);
  return { bodyMode: 'none', body: '' };
}

function bodyFor(ctx: Context, op: Obj, params: Obj[], where: string): BodyResult {
  if (ctx.doc.swagger === '2.0') {
    const consumes = (Array.isArray(op.consumes) ? op.consumes : Array.isArray(ctx.doc.consumes) ? ctx.doc.consumes : []).map(str);
    const bodyParam = params.find((p) => p.in === 'body');
    if (bodyParam) return bodyFromMedia(ctx, pickContentType(consumes.length ? consumes : ['application/json']) ?? 'application/json', { schema: bodyParam.schema, example: bodyParam['x-example'] }, where);
    const formParams = params.filter((p) => p.in === 'formData');
    if (formParams.length) {
      const multipart = consumes.some((c) => /multipart/i.test(c)) || formParams.some((p) => p.type === 'file');
      const fields = formParams.map((p) =>
        p.type === 'file' ? { ...emptyFormField(), key: str(p.name), type: 'file' as const } : { ...emptyFormField(), key: str(p.name), value: asText(exampleFor(ctx, p)) },
      );
      return multipart ? { bodyMode: 'form', body: '', formFields: fields } : { bodyMode: 'urlencoded', body: '', formFields: fields, contentType: 'application/x-www-form-urlencoded' };
    }
    return { bodyMode: 'none', body: '' };
  }
  const requestBody = ctx.deref(op.requestBody);
  const content = isObj(requestBody.content) ? requestBody.content : null;
  if (!content) return { bodyMode: 'none', body: '' };
  const contentType = pickContentType(Object.keys(content));
  if (!contentType) return { bodyMode: 'none', body: '' };
  return bodyFromMedia(ctx, contentType, ctx.deref(content[contentType]), where);
}

/**
 * Documented responses → example responses (so an imported API can be mocked right away).
 * Bodies come from `example`/`examples` or are generated from the schema; `default` is skipped.
 */
function examplesFor(ctx: Context, op: Obj): ResponseExample[] {
  const responses = isObj(op.responses) ? op.responses : {};
  const out: ResponseExample[] = [];
  for (const [code, raw] of Object.entries(responses)) {
    const status = Number(code);
    if (!Number.isInteger(status) || status < 100 || status > 599) continue;
    const res = ctx.deref(raw);
    const label = `${status}${str(res.description).trim() ? ` ${str(res.description).trim()}` : ''}`.slice(0, 80);
    let contentType = '';
    let body: unknown;
    if (ctx.doc.swagger === '2.0') {
      const produces = (Array.isArray(op.produces) ? op.produces : Array.isArray(ctx.doc.produces) ? ctx.doc.produces : ['application/json']).map(str);
      const examples = isObj(res.examples) ? res.examples : {};
      contentType = Object.keys(examples)[0] ?? (res.schema ? (pickContentType(produces) ?? 'application/json') : '');
      body = contentType && contentType in examples ? examples[contentType] : res.schema ? exampleFor(ctx, res.schema) : undefined;
    } else if (isObj(res.content)) {
      contentType = pickContentType(Object.keys(res.content)) ?? '';
      if (contentType) body = mediaExample(ctx, ctx.deref(res.content[contentType]));
    }
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body, null, 2);
    out.push({ id: newRowId(), name: label, status, headers: contentType ? [{ key: 'Content-Type', value: contentType }] : [], body: text });
  }
  return out;
}

export function convertOpenApi(docIn: unknown): PostmanImport {
  if (!looksLikeOpenApi(docIn)) throw new OpenApiImportError('Not an OpenAPI 3.x or Swagger 2.0 document (missing "openapi"/"swagger" or "paths")');
  const doc = docIn as Obj;
  const version = str(doc.openapi || doc.swagger);
  if (doc.openapi && !/^3\./.test(version)) throw new OpenApiImportError(`OpenAPI ${version} is not supported (3.0 and 3.1 are)`);
  const ctx = new Context(doc);
  const info = isObj(doc.info) ? doc.info : {};
  const name = str(info.title).trim() || 'Imported API';

  const baseUrl = baseUrlOf(ctx, doc);
  ctx.variable('baseUrl', baseUrl);

  const rootAuth = authFor(ctx, doc.security, name);
  const folders: ImportedFolder[] = [{ key: 'root', parentKey: null, name, ...(rootAuth ? { auth: rootAuth } : {}) }];
  const folderKey = new Map<string, string>();
  const tagOrder = (Array.isArray(doc.tags) ? doc.tags : []).filter(isObj).map((t) => str(t.name));
  const ensureFolder = (tag: string): string => {
    let key = folderKey.get(tag);
    if (!key) {
      key = `tag:${tag}`;
      folderKey.set(tag, key);
      folders.push({ key, parentKey: 'root', name: tag });
    }
    return key;
  };
  tagOrder.forEach((t) => t && ensureFolder(t));

  const requests: ImportedRequest[] = [];
  for (const [path, pathItemRaw] of Object.entries(doc.paths as Obj)) {
    const pathItem = ctx.deref(pathItemRaw);
    // Operations in document order.
    for (const [key, op] of Object.entries(pathItem)) {
      const method = METHODS.find((m) => m.toLowerCase() === key);
      if (!method || !isObj(op)) continue;
      const opName = str(op.summary).trim() || str(op.operationId).trim() || `${method} ${path}`;
      const where = `${method} ${path}`;
      const rawParams = [...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])].map((p) => ctx.deref(p));
      const params = collectParams(ctx, pathItem, op);

      // Path parameters become {{variables}} so one value serves every request that uses it.
      let urlPath = path;
      for (const p of params.filter((x) => x.in === 'path')) {
        urlPath = urlPath.split(`{${p.name}}`).join(`{{${p.name}}}`);
        ctx.variable(p.name, p.value);
      }
      const query = params.filter((p) => p.in === 'query').map((p) => row(p.name, p.value, p.required));
      const headers = params.filter((p) => p.in === 'header' && !/^(content-type|accept|authorization)$/i.test(p.name)).map((p) => row(p.name, p.value, p.required));
      if (params.some((p) => p.in === 'cookie')) ctx.warn(`${where}: cookie parameters are not imported`);

      const body = bodyFor(ctx, op, rawParams, where);
      // Like the editor does when a body mode is picked, the request carries its Content-Type.
      if (body.contentType) headers.push(row('Content-Type', body.contentType));
      const opAuth = authFor(ctx, op.security, where);

      const url = buildUrlWithParams(`{{baseUrl}}${urlPath}`, query);
      const request: RequestDefinition = {
        method,
        url,
        params: [...query, emptyRow()],
        headers: [...headers, emptyRow()],
        bodyMode: body.bodyMode,
        body: body.body,
        ...(body.formFields ? { formFields: [...body.formFields, emptyFormField()] } : {}),
        auth: opAuth ?? defaultAuth(),
        tests: [],
      };
      const examples = examplesFor(ctx, op);
      if (examples.length) request.examples = examples;
      const tag = Array.isArray(op.tags) && op.tags.length ? str(op.tags[0]) : '';
      requests.push({ parentKey: tag ? ensureFolder(tag) : 'root', name: opName, request });
    }
  }
  if (!requests.length) ctx.warn('The document has no operations');

  // Folders with no requests (tags only listed at the top) are dropped.
  const used = new Set(requests.map((r) => r.parentKey));
  return {
    name,
    folders: folders.filter((f) => f.key === 'root' || used.has(f.key)),
    requests,
    variables: ctx.variables(),
    warnings: ctx.warnings,
  };
}
