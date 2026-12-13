import { signAwsV4 } from './awsSigV4';
import type { HttpMethod, MultipartPart, TlsOptions } from '../types/http';
import { tlsFor } from './certificates';
import type { AppSettings, AuthConfig, OAuth2Token, RequestDefinition } from '../types/workspace';
import { authorizationHeader } from './oauth2';
import { rowsToRecord } from './urlParams';
import { resolveVariables, type VariableScope } from './variableResolver';

export const BODY_METHODS: HttpMethod[] = ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** A request with variables and auth applied — what actually goes over the wire. */
export interface PreparedRequest {
  method: HttpMethod;
  url: string;
  /** Ordered header list (auth header last, replacing a same-named manual header). */
  headers: Array<[string, string]>;
  body: string | null;
  /** Set for form-data bodies (then `body` is null). */
  multipart?: MultipartPart[];
  timeoutMs: number;
  followRedirects: boolean;
  verifySsl: boolean;
  /** Custom CAs / client certificate that apply to this URL (desktop). */
  tls?: TlsOptions;
  unresolved: string[];
  /** Digest auth: answered by the send layer when the server replies 401 with a challenge. */
  digest?: { username: string; password: string };
}

export function normaliseUrl(url: string): string {
  const trimmed = url.trim();
  if (trimmed === '' || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function appendQuery(url: string, name: string, value: string): string {
  const hashIdx = url.indexOf('#');
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
  const sep = base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?';
  return `${base}${sep}${encodeURIComponent(name)}=${encodeURIComponent(value)}${hash}`;
}

/** `inherited`: the collection/folder auth used when the request's auth is "Inherit from parent". */
export function prepareRequest(
  def: RequestDefinition,
  scope: VariableScope,
  settings: AppSettings,
  inherited?: AuthConfig | null,
  /** Access token for OAuth 2.0 auth (obtained beforehand; the builder stays synchronous). */
  oauth2Token?: OAuth2Token | null,
): PreparedRequest {
  const unresolved = new Set<string>();
  const r = (text: string) => {
    const out = resolveVariables(text, scope);
    out.unresolved.forEach((u) => unresolved.add(u));
    return out.value;
  };

  let url = normaliseUrl(r(def.url));
  let digest: PreparedRequest['digest'];
  const headers = new Map<string, [string, string]>(); // lower-case name → [name, value]
  for (const [k, v] of Object.entries(rowsToRecord(def.headers))) {
    const name = r(k).trim();
    if (name) headers.set(name.toLowerCase(), [name, r(v)]);
  }

  const a = def.auth.type === 'inherit' ? (inherited ?? def.auth) : def.auth;
  if (a.type === 'bearer' && a.token.trim()) {
    headers.set('authorization', ['Authorization', `Bearer ${r(a.token).trim()}`]);
  } else if (a.type === 'digest' && (a.username || a.password)) {
    digest = { username: r(a.username), password: r(a.password) };
  } else if (a.type === 'basic' && (a.username || a.password)) {
    headers.set('authorization', ['Authorization', `Basic ${base64Utf8(`${r(a.username)}:${r(a.password)}`)}`]);
  } else if (a.type === 'oauth2' && oauth2Token) {
    headers.set('authorization', ['Authorization', authorizationHeader(oauth2Token)]);
  } else if (a.type === 'apikey' && a.apiKeyName.trim()) {
    const name = r(a.apiKeyName).trim();
    const value = r(a.apiKeyValue);
    if (a.apiKeyIn === 'query') url = appendQuery(url, name, value);
    else headers.set(name.toLowerCase(), [name, value]);
  }

  const hasBody = def.bodyMode !== 'none' && BODY_METHODS.includes(def.method);
  const fields = (def.formFields ?? []).filter((f) => f.enabled && f.key.trim() !== '');
  let body: string | null = null;
  let multipart: MultipartPart[] | undefined;
  if (hasBody && def.bodyMode === 'urlencoded') {
    body = fields
      .filter((f) => f.type === 'text')
      .map((f) => `${encodeURIComponent(r(f.key))}=${encodeURIComponent(r(f.value))}`)
      .join('&');
    if (!headers.has('content-type')) headers.set('content-type', ['Content-Type', 'application/x-www-form-urlencoded']);
  } else if (hasBody && def.bodyMode === 'form') {
    multipart = fields.map((f) =>
      f.type === 'file'
        ? {
            name: r(f.key),
            fileName: f.fileName || 'file',
            ...(f.contentType ? { contentType: f.contentType } : {}),
            ...(f.filePath ? { filePath: f.filePath } : {}),
            ...(f.fileData !== undefined ? { dataBase64: f.fileData } : {}),
          }
        : { name: r(f.key), value: r(f.value) },
    );
    // The client sets multipart/form-data with its own boundary.
    headers.delete('content-type');
  } else if (hasBody && def.bodyMode === 'graphql') {
    const q = def.graphql?.query ?? '';
    const vars = r(def.graphql?.variables ?? '').trim();
    const op = def.graphql?.operationName?.trim();
    // Variables text is inserted as-is (after {{…}} resolution) so the server reports JSON errors verbatim.
    body = `{"query":${JSON.stringify(r(q))}${vars ? `,"variables":${vars}` : ''}${op ? `,"operationName":${JSON.stringify(op)}` : ''}}`;
    if (!headers.has('content-type')) headers.set('content-type', ['Content-Type', 'application/json']);
  } else if (hasBody) {
    body = r(def.body);
  }
  // AWS Signature v4 signs the final URL, headers and body.
  if (a.type === 'awsv4' && a.aws && a.aws.accessKey.trim()) {
    try {
      const signed = signAwsV4(
        {
          method: def.method,
          url,
          headers: [...headers.values()],
          body,
          unsignedPayload: !!multipart,
        },
        {
          accessKey: r(a.aws.accessKey).trim(),
          secretKey: r(a.aws.secretKey),
          sessionToken: r(a.aws.sessionToken),
          region: r(a.aws.region),
          service: r(a.aws.service),
        },
      );
      for (const [k, v] of signed) headers.set(k.toLowerCase(), [k, v]);
    } catch {
      // An invalid URL is reported when sending.
    }
  }
  return {
    ...(digest ? { digest } : {}),
    method: def.method,
    url,
    headers: [...headers.values()],
    body,
    ...(multipart ? { multipart } : {}),
    timeoutMs: settings.timeoutMs,
    followRedirects: settings.followRedirects,
    verifySsl: def.verifySsl === false ? false : settings.verifySsl,
    ...(tlsFor(url, settings.certificates) ? { tls: tlsFor(url, settings.certificates) } : {}),
    unresolved: [...unresolved],
  };
}
