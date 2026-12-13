import { describe, expect, it } from 'vitest';
import { buildMockRoutes, handleMock, routeSegments } from './mock';
import { blankRequest } from './requestModel';
import type { HttpMethod } from '../types/http';
import type { Collection, ResponseExample, SavedRequest } from '../types/workspace';

const ex = (name: string, status: number, body: string, headers: ResponseExample['headers'] = [{ key: 'Content-Type', value: 'application/json' }]): ResponseExample => ({
  id: name,
  name,
  status,
  headers,
  body,
});

let seq = 0;
const saved = (name: string, method: HttpMethod, url: string, examples: ResponseExample[] = [], collectionId = 'root'): SavedRequest => ({
  id: `r${++seq}`,
  collectionId,
  name,
  sortOrder: seq,
  createdAt: 0,
  updatedAt: 0,
  request: { ...blankRequest(url), method, examples },
});

const collections: Collection[] = [
  { id: 'root', parentId: null, name: 'Pets', sortOrder: 0, createdAt: 0, updatedAt: 0 },
  { id: 'other', parentId: null, name: 'Other', sortOrder: 1, createdAt: 0, updatedAt: 0 },
];
const requests = [
  saved('List pets', 'GET', '{{baseUrl}}/pets?limit=10', [ex('All', 200, '[{"id":1}]'), ex('Empty', 200, '[]'), ex('Broken', 500, '{"error":"x"}')]),
  saved('Get pet', 'GET', '{{baseUrl}}/pets/{{petId}}', [ex('Found', 200, '{"id":7}', [{ key: 'Content-Type', value: 'application/json' }, { key: 'Content-Length', value: '999' }])]),
  saved('My pet', 'GET', 'https://api.test/v1/pets/mine', [ex('Mine', 200, '{"mine":true}')]),
  saved('Create pet', 'POST', '{{baseUrl}}/pets', []),
  saved('Delete', 'DELETE', 'api.test/pets/:id', [ex('Gone', 204, '', [])]),
  saved('Elsewhere', 'GET', '{{baseUrl}}/pets', [ex('Nope', 418, '')], 'other'),
];
const routes = buildMockRoutes(collections, requests, 'root');
const call = (method: string, path: string, headers: Record<string, string> = {}) => handleMock(routes, { method, path, headers });

describe('routeSegments', () => {
  it('drops scheme/host and a leading base variable, keeps parameters', () => {
    const text = (url: string) => routeSegments(url).map((s) => ('literal' in s ? s.literal : `:${s.param}`)).join('/');
    expect(text('{{baseUrl}}/pets/{{ petId }}?x=1#h')).toBe('pets/:petId');
    expect(text('https://api.test/v1/pets/:id')).toBe('v1/pets/:id');
    expect(text('api.test/pets/{id}')).toBe('pets/:id');
    expect(text('/a%20b/c')).toBe('a b/c');
    expect(text('{{baseUrl}}')).toBe('');
  });
});

describe('buildMockRoutes', () => {
  it('lists requests under the root in tree order', () => {
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /pets', 'GET /pets/:petId', 'GET /v1/pets/mine', 'POST /pets', 'DELETE /pets/:id']);
  });
});

describe('handleMock', () => {
  it('answers with the first example and adds CORS and X-Mock-Example', () => {
    const r = call('GET', '/pets?limit=1');
    expect(r.status).toBe(200);
    expect(r.body).toBe('[{"id":1}]');
    expect(r.matched).toBe('List pets → All');
    expect(r.headers).toEqual(expect.arrayContaining([{ key: 'Access-Control-Allow-Origin', value: '*' }, { key: 'X-Mock-Example', value: 'All' }]));
  });

  it('picks an example by name or status code header', () => {
    expect(call('GET', '/pets', { 'X-Mock-Response-Name': 'empty' }).body).toBe('[]');
    expect(call('GET', '/pets', { 'x-mock-response-code': '500' }).status).toBe(500);
    expect(call('GET', '/pets', { 'x-mock-response-name': 'missing' }).matched).toBe('List pets → All');
  });

  it('matches parameters, prefers literal segments, and drops stale length headers', () => {
    const r = call('GET', '/pets/42');
    expect(r.body).toBe('{"id":7}');
    expect(r.headers.some((h) => h.key === 'Content-Length')).toBe(false);
    expect(call('GET', '/v1/pets/mine').matched).toBe('My pet → Mine');
    expect(call('DELETE', '/pets/9').status).toBe(204);
  });

  it('explains missing routes and missing examples', () => {
    const notFound = call('PUT', '/pets/1');
    expect(notFound.status).toBe(404);
    expect(JSON.parse(notFound.body)).toMatchObject({ error: 'No mock route for PUT /pets/1', sameShape: ['GET /pets/:petId', 'DELETE /pets/:id'] });
    const empty = call('POST', '/pets');
    expect(empty.status).toBe(501);
    expect(JSON.parse(empty.body).error).toContain('"Create pet" (POST /pets) has no example responses');
  });

  it('answers preflight and HEAD requests', () => {
    expect(call('OPTIONS', '/pets/3')).toMatchObject({ status: 204, body: '' });
    const head = call('HEAD', '/pets');
    expect(head).toMatchObject({ status: 200, body: '', matched: 'List pets → All' });
  });
});
