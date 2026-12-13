import type { HttpMethod } from '../types/http';
import type { Collection, ResponseExample, SavedRequest } from '../types/workspace';
import { requestsInRunOrder } from './runner';

/**
 * Mock server logic shared by the desktop app and the CLI: saved requests become routes
 * (method + path, `{{var}}` / `:var` segments match anything) that answer with their examples.
 */

type Segment = { literal: string } | { param: string };

export interface MockRoute {
  requestId: string;
  name: string;
  method: HttpMethod;
  /** "/pets/:petId" — for logs and the 404 help text. */
  path: string;
  segments: Segment[];
  examples: ResponseExample[];
}

export interface MockRequest {
  method: string;
  /** Path with or without the query string. */
  path: string;
  /** Header names in any case. */
  headers: Record<string, string | string[] | undefined>;
}

export interface MockResponse {
  status: number;
  headers: Array<{ key: string; value: string }>;
  body: string;
  /** Set when a route answered: "<request> → <example>". */
  matched?: string;
}

const CORS_HEADERS = [
  { key: 'Access-Control-Allow-Origin', value: '*' },
  { key: 'Access-Control-Allow-Headers', value: '*' },
  { key: 'Access-Control-Allow-Methods', value: 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD' },
  { key: 'Access-Control-Expose-Headers', value: '*' },
];

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Path segments of a request URL as the mock sees it: scheme/host and a leading `{{baseUrl}}`-style
 * variable are dropped, so `{{baseUrl}}/pets/{{id}}` and `https://api.test/pets/:id` both give `pets/{id}`.
 */
export function routeSegments(url: string): Segment[] {
  let path = url.trim().split('#')[0].split('?')[0];
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(path);
  if (scheme) path = path.slice(scheme[0].length);
  else if (/^\{\{[^}]+\}\}/.test(path)) path = path.replace(/^\{\{[^}]+\}\}/, '');
  else if (!path.startsWith('/')) path = path.includes('/') ? path.slice(path.indexOf('/')) : '';
  return path
    .split('/')
    .filter(Boolean)
    .map((seg) => {
      const v = /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(seg) ?? /^:([A-Za-z0-9_.-]+)$/.exec(seg) ?? /^\{([^{}]+)\}$/.exec(seg);
      return v ? { param: v[1] } : { literal: safeDecode(seg) };
    });
}

function pathText(segments: Segment[]): string {
  return `/${segments.map((s) => ('literal' in s ? s.literal : `:${s.param}`)).join('/')}`;
}

/** Routes for every HTTP request under `rootId`, in tree order. */
export function buildMockRoutes(collections: Collection[], requests: SavedRequest[], rootId: string): MockRoute[] {
  return requestsInRunOrder(collections, requests, rootId)
    .filter(({ request }) => (request.request.protocol ?? 'http') === 'http')
    .map(({ request }) => {
      const segments = routeSegments(request.request.url);
      return { requestId: request.id, name: request.name, method: request.request.method, path: pathText(segments), segments, examples: request.request.examples ?? [] };
    });
}

function header(req: MockRequest, name: string): string | undefined {
  const hit = Object.entries(req.headers).find(([k]) => k.toLowerCase() === name);
  const v = hit?.[1];
  return Array.isArray(v) ? v[0] : v;
}

/** Literal segments weigh more than parameters, so /pets/mine beats /pets/:id. */
function score(route: MockRoute, parts: string[]): number {
  if (route.segments.length !== parts.length) return -1;
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const seg = route.segments[i];
    if ('literal' in seg) {
      if (seg.literal !== parts[i]) return -1;
      total += 2;
    } else total += 1;
  }
  return total;
}

const json = (status: number, data: unknown, extra: Array<{ key: string; value: string }> = []): MockResponse => ({
  status,
  headers: [{ key: 'Content-Type', value: 'application/json' }, ...CORS_HEADERS, ...extra],
  body: `${JSON.stringify(data, null, 2)}\n`,
});

/** The example to send: `x-mock-response-name` / `x-mock-response-code` pick one, else the first. */
export function pickExample(examples: ResponseExample[], req: MockRequest): ResponseExample | undefined {
  const name = header(req, 'x-mock-response-name');
  const code = header(req, 'x-mock-response-code');
  return (
    (name ? examples.find((e) => e.name.toLowerCase() === name.toLowerCase()) : undefined) ??
    (code ? examples.find((e) => String(e.status) === code.trim()) : undefined) ??
    examples[0]
  );
}

export function handleMock(routes: MockRoute[], req: MockRequest): MockResponse {
  const method = req.method.toUpperCase();
  const parts = req.path.split('#')[0].split('?')[0].split('/').filter(Boolean).map(safeDecode);
  const candidates = routes
    .map((r) => ({ r, s: score(r, parts) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s);

  const exact = candidates.filter((x) => x.r.method === method);
  // HEAD falls back to GET routes; preflight requests are answered for any matching path.
  const pool = exact.length ? exact : method === 'HEAD' ? candidates.filter((x) => x.r.method === 'GET') : [];
  if (!pool.length && method === 'OPTIONS' && candidates.length) return { status: 204, headers: [...CORS_HEADERS], body: '' };

  const best = pool.find((x) => x.r.examples.length)?.r ?? pool[0]?.r;
  if (!best) {
    const sameShape = candidates.map((x) => `${x.r.method} ${x.r.path}`);
    return json(404, {
      error: `No mock route for ${method} /${parts.join('/')}`,
      ...(sameShape.length ? { sameShape } : {}),
      routes: routes.filter((r) => r.examples.length).map((r) => `${r.method} ${r.path}`),
    });
  }
  const example = pickExample(best.examples, req);
  if (!example) {
    return json(501, { error: `"${best.name}" (${best.method} ${best.path}) has no example responses`, hint: 'Send the request and use "Save as Example" in the response panel' });
  }
  const headers = example.headers.filter((h) => h.key.toLowerCase() !== 'content-length' && h.key.toLowerCase() !== 'transfer-encoding' && h.key.toLowerCase() !== 'content-encoding');
  const has = (n: string) => headers.some((h) => h.key.toLowerCase() === n.toLowerCase());
  return {
    status: example.status,
    headers: [...headers, ...CORS_HEADERS.filter((h) => !has(h.key)), { key: 'X-Mock-Example', value: example.name }],
    body: method === 'HEAD' ? '' : example.body,
    matched: `${best.name} → ${example.name}`,
  };
}
