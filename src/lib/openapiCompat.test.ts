import { describe, expect, it } from 'vitest';
import { convertOpenApi, looksLikeOpenApi, OpenApiImportError, parseSpecText } from './openapiCompat';

const OAS3_YAML = `
openapi: 3.0.3
info:
  title: Pet Store
  version: 1.0.0
servers:
  - url: https://{env}.pets.test/v1/
    variables:
      env:
        default: api
tags:
  - name: pets
  - name: unused
security:
  - bearerAuth: []
paths:
  /pets:
    get:
      tags: [pets]
      summary: List pets
      parameters:
        - name: limit
          in: query
          required: true
          schema: { type: integer, example: 20 }
        - name: tag
          in: query
          schema: { type: string }
        - name: X-Request-Id
          in: header
          schema: { type: string, format: uuid }
        - name: session
          in: cookie
          schema: { type: string }
    post:
      tags: [pets]
      operationId: createPet
      requestBody:
        content:
          application/json:
            schema: { $ref: '#/components/schemas/NewPet' }
  /pets/{petId}:
    parameters:
      - name: petId
        in: path
        required: true
        schema: { type: string, example: p-42 }
    get:
      tags: [pets]
      summary: Get a pet
      security: []
    delete:
      tags: [pets]
      summary: Delete a pet
      security:
        - apiKey: []
  /login:
    post:
      summary: Log in
      requestBody:
        content:
          application/x-www-form-urlencoded:
            schema:
              type: object
              properties:
                user: { type: string, example: alice }
                pass: { type: string }
  /upload:
    post:
      summary: Upload photo
      security:
        - oauth: [photos:write]
      requestBody:
        content:
          multipart/form-data:
            schema:
              type: object
              properties:
                file: { type: string, format: binary }
                caption: { type: string, default: hello }
components:
  schemas:
    NewPet:
      type: object
      required: [name]
      properties:
        id: { type: integer, readOnly: true }
        name: { type: string, example: Rex }
        tags:
          type: array
          items: { type: string }
        owner: { $ref: '#/components/schemas/Owner' }
    Owner:
      allOf:
        - type: object
          properties:
            email: { type: string, format: email }
        - type: object
          properties:
            since: { type: string, format: date }
  securitySchemes:
    bearerAuth: { type: http, scheme: bearer }
    apiKey: { type: apiKey, in: header, name: X-API-Key }
    oauth:
      type: oauth2
      flows:
        authorizationCode:
          authorizationUrl: https://auth.pets.test/authorize
          tokenUrl: https://auth.pets.test/token
          scopes: { photos:write: Upload }
`;

const SWAGGER2 = {
  swagger: '2.0',
  info: { title: 'Legacy API' },
  host: 'legacy.test',
  basePath: '/api/',
  schemes: ['http', 'https'],
  securityDefinitions: { basic: { type: 'basic' }, cookie: { type: 'apiKey', in: 'cookie', name: 'sid' } },
  paths: {
    '/items/{id}': {
      put: {
        summary: 'Update item',
        consumes: ['application/json'],
        security: [{ basic: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, type: 'integer', default: 7 },
          { name: 'body', in: 'body', schema: { type: 'object', properties: { qty: { type: 'integer', example: 3 } } } },
          { name: 'dryRun', in: 'query', type: 'boolean', enum: [false] },
        ],
      },
    },
    '/files': {
      post: {
        operationId: 'uploadFile',
        security: [{ cookie: [] }],
        parameters: [
          { name: 'file', in: 'formData', type: 'file' },
          { name: 'note', in: 'formData', type: 'string', default: 'n' },
        ],
      },
    },
  },
};

describe('parseSpecText', () => {
  it('reads JSON and YAML', async () => {
    expect(looksLikeOpenApi(await parseSpecText(JSON.stringify(SWAGGER2)))).toBe(true);
    expect(looksLikeOpenApi(await parseSpecText(OAS3_YAML))).toBe(true);
  });
  it('reports syntax errors', async () => {
    await expect(parseSpecText('{ nope')).rejects.toThrow(/Invalid JSON/);
    await expect(parseSpecText('a: [1, 2')).rejects.toThrow(/Invalid YAML/);
    await expect(parseSpecText('  ')).rejects.toBeInstanceOf(OpenApiImportError);
  });
});

describe('convertOpenApi (OpenAPI 3)', () => {
  const load = async () => convertOpenApi(await parseSpecText(OAS3_YAML));

  it('builds one folder per used tag and names requests from summary/operationId', async () => {
    const r = await load();
    expect(r.name).toBe('Pet Store');
    expect(r.folders.map((f) => [f.key, f.parentKey, f.name])).toEqual([
      ['root', null, 'Pet Store'],
      ['tag:pets', 'root', 'pets'],
    ]);
    expect(r.requests.map((q) => `${q.parentKey} ${q.request.method} ${q.name}`)).toEqual([
      'tag:pets GET List pets',
      'tag:pets POST createPet',
      'tag:pets GET Get a pet',
      'tag:pets DELETE Delete a pet',
      'root POST Log in',
      'root POST Upload photo',
    ]);
  });

  it('turns the server and path parameters into environment variables', async () => {
    const r = await load();
    expect(r.variables).toEqual(
      expect.arrayContaining([
        { key: 'baseUrl', value: 'https://api.pets.test/v1' },
        { key: 'petId', value: 'p-42' },
        { key: 'bearerToken', value: '' },
        { key: 'apiKey', value: '' },
        { key: 'clientId', value: '' },
      ]),
    );
    expect(r.requests[2].request.url).toBe('{{baseUrl}}/pets/{{petId}}');
  });

  it('maps query and header parameters (optional ones disabled)', async () => {
    const list = (await load()).requests[0].request;
    expect(list.url).toBe('{{baseUrl}}/pets?limit=20');
    expect(list.params.filter((p) => p.key).map((p) => [p.key, p.value, p.enabled])).toEqual([
      ['limit', '20', true],
      ['tag', 'string', false],
    ]);
    expect(list.headers.filter((h) => h.key).map((h) => [h.key, h.enabled])).toEqual([['X-Request-Id', false]]);
  });

  it('generates JSON bodies from schemas, following $ref and allOf, skipping readOnly', async () => {
    const create = (await load()).requests[1].request;
    expect(create.bodyMode).toBe('json');
    expect(create.headers.filter((h) => h.key).map((h) => [h.key, h.value])).toEqual([['Content-Type', 'application/json']]);
    expect(JSON.parse(create.body)).toEqual({ name: 'Rex', tags: ['string'], owner: { email: 'user@example.com', since: '2026-01-01' } });
  });

  it('maps form bodies, including file parts', async () => {
    const r = await load();
    const login = r.requests[4].request;
    expect(login.bodyMode).toBe('urlencoded');
    expect(login.formFields?.filter((f) => f.key).map((f) => [f.key, f.value])).toEqual([
      ['user', 'alice'],
      ['pass', 'string'],
    ]);
    expect(login.headers.find((h) => h.key === 'Content-Type')?.value).toBe('application/x-www-form-urlencoded');
    const upload = r.requests[5].request;
    expect(upload.bodyMode).toBe('form');
    expect(upload.formFields?.filter((f) => f.key).map((f) => [f.key, f.type, f.value])).toEqual([
      ['file', 'file', ''],
      ['caption', 'text', 'hello'],
    ]);
  });

  it('maps security: global on the collection, overrides per request', async () => {
    const r = await load();
    expect(r.folders[0].auth).toMatchObject({ type: 'bearer', token: '{{bearerToken}}' });
    expect(r.requests[0].request.auth.type).toBe('inherit');
    expect(r.requests[2].request.auth.type).toBe('none');
    expect(r.requests[3].request.auth).toMatchObject({ type: 'apikey', apiKeyName: 'X-API-Key', apiKeyIn: 'header', apiKeyValue: '{{apiKey}}' });
    expect(r.requests[5].request.auth.oauth2).toMatchObject({
      grantType: 'authorization_code',
      authUrl: 'https://auth.pets.test/authorize',
      tokenUrl: 'https://auth.pets.test/token',
      clientId: '{{clientId}}',
      scope: 'photos:write',
    });
  });

  it('warns about what it cannot import', async () => {
    expect((await load()).warnings).toEqual(['GET /pets: cookie parameters are not imported']);
  });
});

describe('convertOpenApi (Swagger 2)', () => {
  const r = convertOpenApi(SWAGGER2);

  it('builds the base URL from scheme, host and basePath', () => {
    expect(r.variables).toEqual(expect.arrayContaining([{ key: 'baseUrl', value: 'https://legacy.test/api' }, { key: 'id', value: '7' }]));
  });

  it('maps body, query and basic auth', () => {
    const put = r.requests[0];
    expect(put.parentKey).toBe('root');
    expect(put.request.url).toBe('{{baseUrl}}/items/{{id}}');
    expect(JSON.parse(put.request.body)).toEqual({ qty: 3 });
    expect(put.request.params.filter((p) => p.key).map((p) => [p.key, p.value, p.enabled])).toEqual([['dryRun', 'false', false]]);
    expect(put.request.auth).toMatchObject({ type: 'basic', username: '{{username}}', password: '{{password}}' });
  });

  it('maps formData with files to multipart and reports unsupported auth', () => {
    const files = r.requests[1];
    expect(files.name).toBe('uploadFile');
    expect(files.request.bodyMode).toBe('form');
    expect(files.request.formFields?.filter((f) => f.key).map((f) => [f.key, f.type])).toEqual([
      ['file', 'file'],
      ['note', 'text'],
    ]);
    expect(r.warnings).toEqual(['POST /files: security scheme cookie (apiKey in cookie) is not supported; set auth manually']);
  });
});

describe('convertOpenApi errors', () => {
  it('rejects non-OpenAPI documents and unsupported versions', () => {
    expect(() => convertOpenApi({ info: {} })).toThrow(OpenApiImportError);
    expect(() => convertOpenApi({ openapi: '4.0.0', paths: {} })).toThrow(/not supported/);
  });

  it('survives recursive schemas and unresolved references', () => {
    const r = convertOpenApi({
      openapi: '3.1.0',
      info: { title: 'Tree' },
      servers: [{ url: '/v2' }],
      paths: {
        '/nodes': {
          post: {
            requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } } },
            responses: {},
          },
          get: { parameters: [{ $ref: '#/components/parameters/Missing' }] },
        },
      },
      components: { schemas: { Node: { type: 'object', properties: { name: { type: ['string', 'null'] }, children: { type: 'array', items: { $ref: '#/components/schemas/Node' } } } } } },
    });
    expect(JSON.parse(r.requests[0].request.body)).toMatchObject({ name: 'string', children: expect.any(Array) });
    expect(r.requests[0].name).toBe('POST /nodes');
    expect(r.warnings).toEqual([
      'Server URL "/v2" is relative; prefix {{baseUrl}} with the API host',
      'Unresolved reference #/components/parameters/Missing',
    ]);
  });
});

describe('convertOpenApi response examples', () => {
  it('turns documented responses into examples (OpenAPI 3)', () => {
    const r = convertOpenApi({
      openapi: '3.0.0',
      info: { title: 'Ex' },
      servers: [{ url: 'https://x.test' }],
      paths: {
        '/pets/{id}': {
          get: {
            responses: {
              '200': { description: 'A pet', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'integer', example: 7 }, name: { type: 'string' } } } } } },
              '404': { $ref: '#/components/responses/NotFound' },
              default: { description: 'Error' },
            },
          },
        },
      },
      components: { responses: { NotFound: { description: 'Missing', content: { 'application/json': { examples: { a: { value: { error: 'nope' } } } } } } } },
    });
    expect(r.requests[0].request.examples?.map((e) => [e.name, e.status, e.headers, JSON.parse(e.body)])).toEqual([
      ['200 A pet', 200, [{ key: 'Content-Type', value: 'application/json' }], { id: 7, name: 'string' }],
      ['404 Missing', 404, [{ key: 'Content-Type', value: 'application/json' }], { error: 'nope' }],
    ]);
  });

  it('reads Swagger 2 examples and schemas', () => {
    const r = convertOpenApi({
      swagger: '2.0',
      info: { title: 'S' },
      host: 'x.test',
      paths: {
        '/a': { get: { produces: ['application/json'], responses: { '200': { description: 'ok', examples: { 'application/json': { ok: true } } }, '204': { description: 'empty' } } } },
        '/b': { get: { responses: { '201': { description: 'made', schema: { type: 'object', properties: { id: { type: 'string', example: 'b1' } } } } } } },
      },
    });
    expect(r.requests[0].request.examples?.map((e) => [e.status, e.body])).toEqual([
      [200, JSON.stringify({ ok: true }, null, 2)],
      [204, ''],
    ]);
    expect(JSON.parse(r.requests[1].request.examples?.[0].body ?? '')).toEqual({ id: 'b1' });
  });
});

