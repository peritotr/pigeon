import type { KeyValueRow } from '../types/http';
import type { Assertion, Capture } from '../types/assertions';
import type { AuthConfig, AwsAuthConfig, GrpcConfig, FormField, OAuth2Config, RequestDefinition, ResponseExample } from '../types/workspace';
import { defaultOAuth2 } from './oauth2';
import { emptyRow, newRowId, parseParamsFromUrl } from './urlParams';

export const DEFAULT_REQUEST_NAME = 'Untitled Request';

/** New requests inherit their collection's auth. */
export function defaultAuth(): AuthConfig {
  return { type: 'inherit', token: '', username: '', password: '', apiKeyName: '', apiKeyValue: '', apiKeyIn: 'header' };
}

export function noAuth(): AuthConfig {
  return { ...defaultAuth(), type: 'none' };
}

const AUTH_TYPES = new Set(['inherit', 'none', 'bearer', 'basic', 'digest', 'apikey', 'oauth2', 'awsv4']);

export function defaultAws(): AwsAuthConfig {
  return { accessKey: '', secretKey: '', sessionToken: '', region: 'us-east-1', service: '' };
}

/** Normalises stored/partial auth (missing type → inherit). */
export function sanitizeAuth(a: Partial<AuthConfig> | null | undefined): AuthConfig {
  const v = a ?? {};
  return {
    type: AUTH_TYPES.has(v.type as string) ? (v.type as AuthConfig['type']) : 'inherit',
    token: str(v.token),
    username: str(v.username),
    password: str(v.password),
    apiKeyName: str(v.apiKeyName),
    apiKeyValue: str(v.apiKeyValue),
    apiKeyIn: v.apiKeyIn === 'query' ? 'query' : 'header',
    ...(v.oauth2 ? { oauth2: sanitizeOAuth2(v.oauth2) } : {}),
    ...(v.aws && typeof v.aws === 'object'
      ? {
          aws: {
            accessKey: str(v.aws.accessKey),
            secretKey: str(v.aws.secretKey),
            sessionToken: str(v.aws.sessionToken),
            region: str(v.aws.region) || defaultAws().region,
            service: str(v.aws.service),
          },
        }
      : {}),
  };
}

function sanitizeOAuth2(o: Partial<OAuth2Config>): OAuth2Config {
  const d = defaultOAuth2();
  return {
    grantType: o.grantType === 'client_credentials' ? 'client_credentials' : 'authorization_code',
    authUrl: str(o.authUrl),
    tokenUrl: str(o.tokenUrl),
    clientId: str(o.clientId),
    clientSecret: str(o.clientSecret),
    scope: str(o.scope),
    audience: str(o.audience),
    usePkce: typeof o.usePkce === 'boolean' ? o.usePkce : d.usePkce,
    clientAuth: o.clientAuth === 'header' ? 'header' : 'body',
  };
}

export function emptyFormField(): FormField {
  return { id: newRowId(), key: '', value: '', enabled: true, type: 'text' };
}

const BODY_MODES = new Set(['none', 'json', 'text', 'urlencoded', 'form', 'graphql']);
const isBlankField = (f: FormField) => f.key === '' && f.value === '' && !f.fileName;

function sanitizeFormFields(list: unknown): FormField[] {
  const out: FormField[] = (Array.isArray(list) ? list : [])
    .filter((f): f is Partial<FormField> => !!f && typeof f === 'object')
    .map((f) => ({
      id: newRowId(),
      key: str(f.key),
      value: str(f.value),
      enabled: f.enabled !== false,
      type: f.type === 'file' ? 'file' : 'text',
      ...(f.fileName ? { fileName: str(f.fileName) } : {}),
      ...(f.contentType ? { contentType: str(f.contentType) } : {}),
      ...(f.filePath ? { filePath: str(f.filePath) } : {}),
      ...(f.fileData ? { fileData: str(f.fileData) } : {}),
    }) as FormField)
    .filter((f) => !isBlankField(f));
  return [...out, emptyFormField()];
}

export function blankRequest(url = ''): RequestDefinition {
  return {
    method: 'GET',
    url,
    params: [...parseParamsFromUrl(url), emptyRow()],
    headers: [emptyRow()],
    bodyMode: 'none',
    body: '',
    formFields: [emptyFormField()],
    auth: defaultAuth(),
    tests: [],
    captures: [],
  };
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);

export function sanitizeGrpc(g: Partial<GrpcConfig>): GrpcConfig {
  const protoFiles = strList(g.protoFiles);
  const importPaths = strList(g.importPaths);
  return {
    service: str(g.service),
    method: str(g.method),
    ...(protoFiles.length ? { protoFiles } : {}),
    ...(importPaths.length ? { importPaths } : {}),
    ...(Array.isArray(g.protoSources) && g.protoSources.length
      ? { protoSources: g.protoSources.filter((x) => x && typeof x.name === 'string' && typeof x.content === 'string').map((x) => ({ name: x.name, content: x.content })) }
      : {}),
    ...(g.transport === 'grpc-web' ? { transport: 'grpc-web' as const } : {}),
    ...(g.clientStreaming === true ? { clientStreaming: true } : {}),
    ...(g.serverStreaming === true ? { serverStreaming: true } : {}),
  };
}

export function sanitizeCaptures(list: unknown): Capture[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((c): c is Partial<Capture> => !!c && typeof c === 'object')
    .map((c) => ({
      id: str(c.id) || newRowId(),
      enabled: c.enabled !== false,
      source: c.source === 'header' || c.source === 'status' ? c.source : 'jsonpath',
      path: str(c.path),
      variable: str(c.variable),
    }));
}

export function sanitizeExamples(list: unknown): ResponseExample[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((e): e is Partial<ResponseExample> => !!e && typeof e === 'object')
    .map((e, i) => {
      const status = Number(e.status);
      return {
        id: str(e.id) || newRowId(),
        name: str(e.name) || `Example ${i + 1}`,
        status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : 200,
        headers: (Array.isArray(e.headers) ? e.headers : [])
          .filter((h): h is { key: string; value: string } => !!h && typeof h === 'object' && typeof h.key === 'string' && h.key.trim() !== '')
          .map((h) => ({ key: h.key, value: str(h.value) })),
        body: str(e.body),
      };
    });
}

const SOURCES = new Set(['status', 'time', 'jsonpath', 'header']);
const OPERATORS = new Set(['equals', 'less_than', 'exists', 'contains']);

export function sanitizeTests(list: unknown): Assertion[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((t): t is Partial<Assertion> => !!t && typeof t === 'object')
    .map((t) => ({
      id: str(t.id) || newRowId(),
      enabled: t.enabled !== false,
      source: SOURCES.has(t.source as string) ? (t.source as Assertion['source']) : 'status',
      path: str(t.path),
      operator: OPERATORS.has(t.operator as string) ? (t.operator as Assertion['operator']) : 'equals',
      expected: str(t.expected),
    }));
}

const meaningful = (rows: KeyValueRow[]) =>
  rows.filter((r) => r.key !== '' || r.value !== '').map(({ key, value, enabled }) => ({ key, value, enabled }));

/** Only the fields that matter for the active auth type. */
function meaningfulAuth(a: AuthConfig) {
  switch (a.type) {
    case 'bearer':
      return { type: a.type, token: a.token };
    case 'basic':
    case 'digest':
      return { type: a.type, username: a.username, password: a.password };
    case 'awsv4':
      return { type: a.type, aws: a.aws ?? defaultAws() };
    case 'apikey':
      return { type: a.type, name: a.apiKeyName, value: a.apiKeyValue, in: a.apiKeyIn };
    case 'oauth2':
      return { type: a.type, oauth2: a.oauth2 ?? defaultOAuth2() };
    default:
      return { type: a.type };
  }
}

/** Stable JSON for dirty checks: ignores row ids, empty trailing rows and inactive auth fields. */
export function normalizeRequest(r: RequestDefinition): string {
  return JSON.stringify({
    protocol: r.protocol && r.protocol !== 'http' ? r.protocol : undefined,
    method: r.method,
    url: r.url,
    params: meaningful(r.params),
    headers: meaningful(r.headers),
    bodyMode: r.bodyMode,
    body: r.bodyMode === 'json' || r.bodyMode === 'text' ? r.body : '',
    form:
      r.bodyMode === 'form' || r.bodyMode === 'urlencoded'
        ? (r.formFields ?? [])
            .filter((f) => !isBlankField(f))
            .map(({ key, value, enabled, type, fileName, filePath, fileData }) => ({ key, value, enabled, type, fileName, filePath, size: fileData?.length }))
        : undefined,
    graphql: r.bodyMode === 'graphql' ? { q: r.graphql?.query ?? '', v: r.graphql?.variables ?? '', o: r.graphql?.operationName || undefined } : undefined,
    auth: meaningfulAuth(r.auth),
    tests: r.tests.map(({ enabled, source, path, operator, expected }) => ({ enabled, source, path, operator, expected })),
    captures: (r.captures ?? []).map(({ enabled, source, path, variable }) => ({ enabled, source, path, variable })),
    script: r.preRequestScript?.trim() ? r.preRequestScript : undefined,
    grpc: r.protocol === 'grpc' && r.grpc ? r.grpc : undefined,
    verifySsl: r.verifySsl === false ? false : undefined,
  });
}

/** Copy for storage: drops blank rows (they're re-added when opened). */
export function toStoredRequest(r: RequestDefinition): RequestDefinition {
  const strip = (rows: KeyValueRow[]) => rows.filter((row) => row.key !== '' || row.value !== '');
  return { ...r, params: strip(r.params), headers: strip(r.headers), formFields: (r.formFields ?? []).filter((f) => !isBlankField(f)) };
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** Copy for the editor: fresh row ids + one trailing blank row per table. Tolerates partial/old data. */
export function toEditableRequest(r: Partial<RequestDefinition> | null | undefined): RequestDefinition {
  const base = blankRequest();
  const rows = (list: KeyValueRow[] | undefined) => [
    ...(Array.isArray(list) ? list : [])
      .filter((row) => row && (row.key !== '' || row.value !== ''))
      .map((row) => ({ id: newRowId(), key: String(row.key ?? ''), value: String(row.value ?? ''), enabled: row.enabled !== false })),
    emptyRow(),
  ];
  return {
    ...(r?.protocol === 'sse' || r?.protocol === 'ws' || r?.protocol === 'grpc' ? { protocol: r.protocol } : {}),
    ...(r?.grpc && typeof r.grpc === 'object' ? { grpc: sanitizeGrpc(r.grpc) } : {}),
    method: r?.method ?? base.method,
    url: str(r?.url),
    params: rows(r?.params),
    headers: rows(r?.headers),
    bodyMode: BODY_MODES.has(r?.bodyMode as string) ? (r?.bodyMode as RequestDefinition['bodyMode']) : 'none',
    body: str(r?.body),
    formFields: sanitizeFormFields(r?.formFields),
    ...(r?.graphql
      ? { graphql: { query: str(r.graphql.query), variables: str(r.graphql.variables), ...(r.graphql.operationName ? { operationName: str(r.graphql.operationName) } : {}) } }
      : {}),
    auth: sanitizeAuth(r?.auth),
    tests: sanitizeTests(r?.tests),
    captures: sanitizeCaptures(r?.captures),
    ...(typeof r?.preRequestScript === 'string' && r.preRequestScript.trim() ? { preRequestScript: r.preRequestScript } : {}),
    ...(r?.verifySsl === false ? { verifySsl: false } : {}),
    ...(Array.isArray(r?.examples) && r.examples.length ? { examples: sanitizeExamples(r.examples) } : {}),
  };
}

/** Short label from a URL, e.g. "/users/1" for unsaved tabs and history. */
export function nameFromUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return DEFAULT_REQUEST_NAME;
  const noQuery = trimmed.split(/[?#]/)[0];
  const withoutScheme = noQuery.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const slash = withoutScheme.indexOf('/');
  const host = slash >= 0 ? withoutScheme.slice(0, slash) : withoutScheme;
  const path = slash >= 0 ? withoutScheme.slice(slash) : '';
  return path && path !== '/' ? path : host || DEFAULT_REQUEST_NAME;
}
