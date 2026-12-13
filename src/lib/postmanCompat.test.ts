import { describe, expect, it } from 'vitest';
import { EXTENSION_KEY, exportPostmanCollection, LEGACY_EXTENSION_KEY, parsePostmanCollection, POSTMAN_SCHEMA_V21 } from './postmanCompat';
import { blankRequest } from './requestModel';
import type { Collection, SavedRequest } from '../types/workspace';

const sample = {
  info: { name: 'E-Commerce API', schema: POSTMAN_SCHEMA_V21 },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] },
  variable: [{ key: 'base_url', value: 'https://api.acme-shop.dev' }, { key: 'off', value: 'x', disabled: true }],
  item: [
    {
      name: 'Orders',
      item: [
        {
          name: 'Create Order',
          request: {
            method: 'POST',
            header: [{ key: 'Content-Type', value: 'application/json' }, { key: 'X-Debug', value: '1', disabled: true }],
            body: { mode: 'raw', raw: '{"currency":"TRY"}', options: { raw: { language: 'json' } } },
            url: {
              raw: '{{base_url}}/api/v2/orders?include=items',
              host: ['{{base_url}}'],
              path: ['api', 'v2', 'orders'],
              query: [{ key: 'include', value: 'items' }, { key: 'page', value: '2', disabled: true }],
            },
          },
        },
        {
          name: 'Public list',
          request: { method: 'GET', url: '{{base_url}}/api/v2/orders', auth: { type: 'noauth' } },
        },
      ],
    },
    {
      name: 'Auth',
      auth: { type: 'basic', basic: { username: 'ali', password: 'secret' } }, // v2.0 object form
      item: [
        { name: 'Login', request: { method: 'POST', url: { protocol: 'https', host: ['auth', 'acme', 'dev'], port: '8443', path: ['login'] }, body: { mode: 'urlencoded', urlencoded: [{ key: 'grant type', value: 'a&b' }] } } },
        { name: 'Upload', request: { method: 'PUT', url: 'https://x.test', body: { mode: 'formdata', formdata: [{ key: 'title', value: 'Hi', type: 'text' }, { key: 'doc', type: 'file', src: '/tmp/doc.pdf' }] }, auth: { type: 'oauth2', oauth2: [{ key: 'grant_type', value: 'password' }] } } },
      ],
    },
    { name: 'GraphQL', request: { method: 'POST', url: 'https://gql.test', body: { mode: 'graphql', graphql: { query: '{ me { id } }', variables: '{"a":1}' } } } },
    { name: 'String request', request: 'https://plain.test/ping' },
  ],
};

const headersOf = (r: { request: { headers: Array<{ key: string; value: string; enabled: boolean }> } }) =>
  r.request.headers.filter((h) => h.key).map((h) => [h.key, h.value, h.enabled]);

describe('OAuth 2.0 auth', () => {
  it('imports and exports PKCE authorization code settings', () => {
    const out = parsePostmanCollection(
      JSON.stringify({
        info: { name: 'O', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
        auth: {
          type: 'oauth2',
          oauth2: [
            { key: 'grant_type', value: 'authorization_code_with_pkce' },
            { key: 'authUrl', value: 'https://id/authorize' },
            { key: 'accessTokenUrl', value: 'https://id/token' },
            { key: 'clientId', value: '{{cid}}' },
            { key: 'scope', value: 'openid' },
            { key: 'client_authentication', value: 'header' },
          ],
        },
        item: [],
      }),
    );
    const auth = out.folders[0].auth;
    expect(auth?.oauth2).toMatchObject({ grantType: 'authorization_code', usePkce: true, authUrl: 'https://id/authorize', tokenUrl: 'https://id/token', clientId: '{{cid}}', clientAuth: 'header' });
    const root: Collection = { id: 'c1', name: 'O', parentId: null, sortOrder: 0, createdAt: 0, updatedAt: 0, auth };
    const back = exportPostmanCollection('c1', [root], [], 'pid') as unknown as { auth: { oauth2: Array<{ key: string; value: string }> } };
    expect(Object.fromEntries(back.auth.oauth2.map((p) => [p.key, p.value]))).toMatchObject({ grant_type: 'authorization_code_with_pkce', accessTokenUrl: 'https://id/token', client_authentication: 'header' });
  });
});

describe('parsePostmanCollection', () => {
  const out = parsePostmanCollection(JSON.stringify(sample));
  const byName = (n: string) => out.requests.find((r) => r.name === n)!;

  it('builds folders in parent-first order', () => {
    expect(out.name).toBe('E-Commerce API');
    expect(out.folders.map((f) => [f.key, f.parentKey, f.name])).toEqual([
      ['root', null, 'E-Commerce API'],
      ['f1', 'root', 'Orders'],
      ['f2', 'root', 'Auth'],
    ]);
    expect(out.requests.map((r) => [r.parentKey, r.name])).toEqual([
      ['f1', 'Create Order'], ['f1', 'Public list'], ['f2', 'Login'], ['f2', 'Upload'], ['root', 'GraphQL'], ['root', 'String request'],
    ]);
  });

  it('converts url, params, headers and raw JSON body', () => {
    const r = byName('Create Order').request;
    expect([r.method, r.url, r.bodyMode, r.body]).toEqual(['POST', '{{base_url}}/api/v2/orders?include=items', 'json', '{"currency":"TRY"}']);
    expect(r.params.filter((p) => p.key).map((p) => [p.key, p.value, p.enabled])).toEqual([['include', 'items', true], ['page', '2', false]]);
    expect(headersOf(byName('Create Order'))).toEqual([['Content-Type', 'application/json', true], ['X-Debug', '1', false]]);
  });

  it('keeps auth on the collection / folders and marks requests as inherit, honours noauth', () => {
    expect(out.folders[0].auth).toMatchObject({ type: 'bearer', token: '{{token}}' });
    expect(out.folders.find((f) => f.name === 'Auth')?.auth).toMatchObject({ type: 'basic', username: 'ali', password: 'secret' });
    expect(out.folders.find((f) => f.name === 'Orders')?.auth).toBeUndefined();
    expect(byName('Create Order').request.auth.type).toBe('inherit');
    expect(byName('Login').request.auth.type).toBe('inherit');
    expect(byName('Public list').request.auth.type).toBe('none');
  });

  it('converts urlencoded and graphql bodies, structured URLs and string requests', () => {
    const login = byName('Login').request;
    expect(login.url).toBe('https://auth.acme.dev:8443/login');
    expect(login.bodyMode).toBe('urlencoded');
    expect(login.formFields?.filter((f) => f.key).map((f) => [f.key, f.value])).toEqual([['grant type', 'a&b']]);
    const upload = byName('Upload').request;
    expect(upload.bodyMode).toBe('form');
    expect(upload.formFields?.filter((f) => f.key).map((f) => [f.key, f.type, f.value, f.filePath])).toEqual([
      ['title', 'text', 'Hi', undefined],
      ['doc', 'file', '', '/tmp/doc.pdf'],
    ]);
    expect(headersOf(byName('Login'))).toEqual([['Content-Type', 'application/x-www-form-urlencoded', true]]);
    expect(byName('GraphQL').request.bodyMode).toBe('graphql');
    expect(byName('GraphQL').request.graphql).toEqual({ query: '{ me { id } }', variables: '{"a":1}' });
    expect(byName('String request').request).toMatchObject({ method: 'GET', url: 'https://plain.test/ping' });
  });

  it('collects variables and warnings', () => {
    expect(out.variables).toEqual([{ key: 'base_url', value: 'https://api.acme-shop.dev' }]);
    expect(out.warnings).toEqual(['Upload: OAuth 2.0 grant "password" is not supported and was skipped']);
  });

  it('rejects invalid files', () => {
    expect(() => parsePostmanCollection('{')).toThrow('File is not valid JSON');
    expect(() => parsePostmanCollection('{"a":1}')).toThrow('Not a Postman collection');
    expect(() => parsePostmanCollection('{"info":{"schema":"https://schema.getpostman.com/json/collection/v1.0.0/collection.json"},"item":[]}')).toThrow(
      'Unsupported schema',
    );
  });
});

describe('exportPostmanCollection', () => {
  it('round-trips through the importer', () => {
    const imported = parsePostmanCollection(JSON.stringify(sample));
    // Materialise like the app does (keys → ids).
    const ids = new Map(imported.folders.map((f, i) => [f.key, `c${i}`]));
    const collections: Collection[] = imported.folders.map((f, i) => ({
      id: ids.get(f.key)!, parentId: f.parentKey ? ids.get(f.parentKey)! : null, name: f.name, sortOrder: i, createdAt: 0, updatedAt: 0, ...(f.auth ? { auth: f.auth } : {}),
    }));
    const requests: SavedRequest[] = imported.requests.map((r, i) => ({
      id: `r${i}`, collectionId: ids.get(r.parentKey)!, name: r.name, sortOrder: i, request: r.request, createdAt: 0, updatedAt: 0,
    }));
    const doc = exportPostmanCollection('c0', collections, requests, 'pm-1');
    expect(doc.info).toEqual({ _postman_id: 'pm-1', name: 'E-Commerce API', schema: POSTMAN_SCHEMA_V21 });
    const create = (doc.item[0].item ?? [])[0];
    expect(create.request).toMatchObject({
      method: 'POST',
      url: { raw: '{{base_url}}/api/v2/orders?include=items', host: ['{{base_url}}'], path: ['api', 'v2', 'orders'] },
    });
    expect(typeof create.request === 'object' && create.request.auth).toBeFalsy();
    expect(doc.auth).toMatchObject({ type: 'bearer' });

    const again = parsePostmanCollection(JSON.stringify(doc));
    expect(again.requests.map((r) => [r.name, r.request.method, r.request.url, r.request.auth.type])).toEqual(
      imported.requests.map((r) => [r.name, r.request.method, r.request.url, r.request.auth.type]),
    );
    expect(again.folders.map((f) => f.name)).toEqual(imported.folders.map((f) => f.name));
    const bodyModes = (x: typeof imported) => x.requests.map((r) => [r.name, r.request.bodyMode, (r.request.formFields ?? []).filter((f) => f.key).length]);
    expect(bodyModes(again)).toEqual(bodyModes(imported));
    expect(again.folders.map((f) => f.auth?.type)).toEqual(imported.folders.map((f) => f.auth?.type));
  });

  it('keeps tests and captures in the x-pigeon extension', () => {
    const request = {
      ...blankRequest('https://api.test/login'),
      method: 'POST' as const,
      tests: [{ id: 't1', enabled: true, source: 'status' as const, path: '', operator: 'equals' as const, expected: '200' }],
      captures: [{ id: 'c1', enabled: true, source: 'jsonpath' as const, path: '$.token', variable: 'token' }],
    };
    const collections: Collection[] = [{ id: 'root', parentId: null, name: 'Ext', sortOrder: 0, createdAt: 0, updatedAt: 0 }];
    const requests: SavedRequest[] = [
      { id: 'r1', collectionId: 'root', name: 'Login', sortOrder: 0, request, createdAt: 0, updatedAt: 0 },
      { id: 'r2', collectionId: 'root', name: 'Plain', sortOrder: 1, request: blankRequest('https://api.test/'), createdAt: 0, updatedAt: 0 },
    ];
    const doc = exportPostmanCollection('root', collections, requests, 'pm-2');
    expect(doc.item[0][EXTENSION_KEY]).toEqual({ tests: request.tests, captures: request.captures });
    expect(EXTENSION_KEY in doc.item[1]).toBe(false);
    const again = parsePostmanCollection(JSON.stringify(doc));
    expect(again.requests[0].request.tests).toEqual(request.tests);
    expect(again.requests[0].request.captures).toEqual(request.captures);
    expect(again.requests[1].request.tests).toEqual([]);
  });

  it('still reads tests from exports made under the old x-api-client key', () => {
    const tests = [{ id: 't1', enabled: true, source: 'status', path: '', operator: 'equals', expected: '200' }];
    const doc = { info: { name: 'Old', schema: POSTMAN_SCHEMA_V21 }, item: [{ name: 'Ping', request: { method: 'GET', url: 'https://api.test/' }, [LEGACY_EXTENSION_KEY]: { tests } }] };
    expect(parsePostmanCollection(JSON.stringify(doc)).requests[0].request.tests).toEqual(tests);
  });

  it('maps examples to Postman responses and back', () => {
    const request = {
      ...blankRequest('https://api.test/pets'),
      examples: [
        { id: 'e1', name: 'Found', status: 200, headers: [{ key: 'Content-Type', value: 'application/json' }], body: '[1]' },
        { id: 'e2', name: 'Teapot', status: 418, headers: [], body: 'short and stout' },
      ],
    };
    const collections: Collection[] = [{ id: 'root', parentId: null, name: 'Ex', sortOrder: 0, createdAt: 0, updatedAt: 0 }];
    const requests: SavedRequest[] = [{ id: 'r1', collectionId: 'root', name: 'Pets', sortOrder: 0, request, createdAt: 0, updatedAt: 0 }];
    const doc = exportPostmanCollection('root', collections, requests, 'pm-3');
    expect(doc.item[0].response).toEqual([
      { name: 'Found', status: 'OK', code: 200, _postman_previewlanguage: 'json', header: [{ key: 'Content-Type', value: 'application/json' }], body: '[1]' },
      { name: 'Teapot', status: '', code: 418, _postman_previewlanguage: 'text', header: [], body: 'short and stout' },
    ]);
    const again = parsePostmanCollection(JSON.stringify(doc));
    expect(again.requests[0].request.examples?.map(({ name, status, headers, body }) => ({ name, status, headers, body }))).toEqual(
      request.examples.map(({ name, status, headers, body }) => ({ name, status, headers, body })),
    );
  });
});

