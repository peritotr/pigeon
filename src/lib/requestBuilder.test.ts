import { noAuth } from './requestModel';
import { describe, expect, it } from 'vitest';
import { base64Utf8, normaliseUrl, prepareRequest } from './requestBuilder';
import { blankRequest, defaultAuth } from './requestModel';
import { buildScope } from './variableResolver';
import { DEFAULT_SETTINGS, GLOBAL_ENV_ID, type Environment, type RequestDefinition } from '../types/workspace';

const scope = buildScope(
  [
    {
      id: GLOBAL_ENV_ID, name: 'Global', color: '', sortOrder: 0, createdAt: 0, updatedAt: 0,
      variables: [
        { id: '1', key: 'base_url', value: 'https://api.test', enabled: true, isSecret: false },
        { id: '2', key: 'token', value: 'tok_1', enabled: true, isSecret: true },
        { id: '3', key: 'user', value: 'ayşe', enabled: true, isSecret: false },
      ],
    } satisfies Environment,
  ],
  null,
);

const def = (patch: Partial<RequestDefinition>): RequestDefinition => ({ ...blankRequest(), ...patch });
const row = (key: string, value: string, enabled = true) => ({ id: key, key, value, enabled });

describe('prepareRequest', () => {
  it('resolves variables in URL, headers and body', () => {
    const p = prepareRequest(
      def({
        method: 'POST',
        url: '{{base_url}}/users?t={{token}}',
        headers: [row('X-Token', '{{token}}'), row('X-Off', '1', false)],
        bodyMode: 'json',
        body: '{"u":"{{user}}","m":"{{missing}}"}',
      }),
      scope,
      DEFAULT_SETTINGS,
    );
    expect(p.url).toBe('https://api.test/users?t=tok_1');
    expect(p.headers).toEqual([['X-Token', 'tok_1']]);
    expect(p.body).toBe('{"u":"ayşe","m":"{{missing}}"}');
    expect(p.unresolved).toEqual(['missing']);
  });

  it('applies bearer, basic and api key auth', () => {
    const bearer = prepareRequest(
      def({ url: 'x.test', headers: [row('authorization', 'old')], auth: { ...defaultAuth(), type: 'bearer', token: '{{token}}' } }),
      scope,
      DEFAULT_SETTINGS,
    );
    expect(bearer.url).toBe('http://x.test');
    expect(bearer.headers).toEqual([['Authorization', 'Bearer tok_1']]);

    const basic = prepareRequest(def({ auth: { ...defaultAuth(), type: 'basic', username: '{{user}}', password: 'p' } }), scope, DEFAULT_SETTINGS);
    expect(basic.headers).toEqual([['Authorization', `Basic ${base64Utf8('ayşe:p')}`]]);

    const header = prepareRequest(def({ auth: { ...defaultAuth(), type: 'apikey', apiKeyName: 'X-Api-Key', apiKeyValue: 'k' } }), scope, DEFAULT_SETTINGS);
    expect(header.headers).toEqual([['X-Api-Key', 'k']]);

    const query = prepareRequest(
      def({ url: 'https://a.test/p?x=1#h', auth: { ...defaultAuth(), type: 'apikey', apiKeyName: 'api key', apiKeyValue: 'a&b', apiKeyIn: 'query' } }),
      scope,
      DEFAULT_SETTINGS,
    );
    expect(query.url).toBe('https://a.test/p?x=1&api%20key=a%26b#h');
  });

  it('drops the body for GET and applies settings / per-request SSL override', () => {
    const p = prepareRequest(def({ method: 'GET', bodyMode: 'json', body: '{}', verifySsl: false }), scope, { ...DEFAULT_SETTINGS, timeoutMs: 5 });
    expect([p.body, p.timeoutMs, p.verifySsl]).toEqual([null, 5, false]);
    expect(prepareRequest(def({}), scope, { ...DEFAULT_SETTINGS, verifySsl: false }).verifySsl).toBe(false);
  });
});

describe('form bodies', () => {
  const field = (key: string, value: string, extra: Record<string, unknown> = {}) => ({ id: key, key, value, enabled: true, type: 'text' as const, ...extra });
  it('encodes urlencoded fields with variables and sets the content type', () => {
    const p = prepareRequest(
      def({ method: 'POST', bodyMode: 'urlencoded', formFields: [field('user', '{{user}}'), field('a b', 'x&y'), field('off', '1', { enabled: false }), field('', 'blank')] }),
      scope,
      DEFAULT_SETTINGS,
    );
    expect(p.body).toBe('user=ay%C5%9Fe&a%20b=x%26y');
    expect(p.headers).toEqual([['Content-Type', 'application/x-www-form-urlencoded']]);
  });
  it('builds multipart parts and drops a manual Content-Type', () => {
    const p = prepareRequest(
      def({
        method: 'POST',
        bodyMode: 'form',
        headers: [row('Content-Type', 'application/json')],
        formFields: [field('t', '{{token}}'), field('f', '', { type: 'file', fileName: 'a.txt', fileData: 'aGk=', contentType: 'text/plain' }), field('p', '', { type: 'file', filePath: '/tmp/x.bin' })],
      }),
      scope,
      DEFAULT_SETTINGS,
    );
    expect(p.body).toBeNull();
    expect(p.headers).toEqual([]);
    expect(p.multipart).toEqual([
      { name: 't', value: 'tok_1' },
      { name: 'f', fileName: 'a.txt', contentType: 'text/plain', dataBase64: 'aGk=' },
      { name: 'p', fileName: 'file', filePath: '/tmp/x.bin' },
    ]);
  });
});

describe('oauth2', () => {
  it('adds the obtained token as Authorization', () => {
    const auth = { ...noAuth(), type: 'oauth2' as const };
    const p = prepareRequest(def({ auth }), scope, DEFAULT_SETTINGS, null, { accessToken: 'tok', tokenType: 'bearer', obtainedAt: 0 });
    expect(p.headers).toEqual([['Authorization', 'Bearer tok']]);
    expect(prepareRequest(def({ auth }), scope, DEFAULT_SETTINGS).headers).toEqual([]);
  });
});

describe('graphql body', () => {
  it('sends query, resolved variables and operation name as JSON', () => {
    const p = prepareRequest(
      def({ method: 'POST', bodyMode: 'graphql', graphql: { query: 'query Me($u: String) { me(u: $u) { id } }', variables: '{"u": "{{user}}"}', operationName: 'Me' } }),
      scope,
      DEFAULT_SETTINGS,
    );
    expect(JSON.parse(p.body as string)).toEqual({ query: 'query Me($u: String) { me(u: $u) { id } }', variables: { u: 'ayşe' }, operationName: 'Me' });
    expect(p.headers).toEqual([['Content-Type', 'application/json']]);
  });
  it('omits empty variables', () => {
    const p = prepareRequest(def({ method: 'POST', bodyMode: 'graphql', graphql: { query: '{ a }', variables: '  ' } }), scope, DEFAULT_SETTINGS);
    expect(p.body).toBe('{"query":"{ a }"}');
  });
});

describe('helpers', () => {
  it('normaliseUrl adds http:// only when needed', () => {
    expect(normaliseUrl(' api.test/x ')).toBe('http://api.test/x');
    expect(normaliseUrl('https://a')).toBe('https://a');
  });
  it('base64Utf8 handles non-ASCII', () => {
    expect(base64Utf8('ğ')).toBe('xJ8=');
  });
});
