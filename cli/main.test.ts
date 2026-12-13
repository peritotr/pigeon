import { createHash, createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportPostmanCollection } from '../src/lib/postmanCompat';
import { blankRequest, noAuth } from '../src/lib/requestModel';
import type { Assertion, Capture } from '../src/types/assertions';
import type { AuthConfig, Collection, Environment, RequestDefinition, SavedRequest } from '../src/types/workspace';
import { toFolderFiles } from '../src/lib/workspaceFolder';
import { startTestGrpcServer } from '../server/src/testing/grpcTestServer';
import { main, mock } from './main';
import { sendNode } from './nodeHttp';

let server: http.Server;
let base = '';
let dir = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const json = (status: number, data: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        res.end(JSON.stringify(data));
      };
      const url = new URL(req.url ?? '/', 'http://x');
      switch (url.pathname) {
        case '/login':
          return json(200, { token: `tok-${JSON.parse(body || '{}').user ?? 'anon'}` });
        case '/me':
          return req.headers.authorization === 'Bearer tok-alice' ? json(200, { user: 'alice' }) : json(401, { error: 'unauthorized' });
        case '/session/login':
          res.writeHead(302, { Location: '/session/me', 'Set-Cookie': 'sid=s-42; Path=/session; HttpOnly' });
          return res.end();
        case '/session/me':
          return req.headers.cookie === 'sid=s-42' ? json(200, { session: 's-42' }) : json(401, { cookie: req.headers.cookie ?? null });
        case '/signed': {
          const ts = String(req.headers['x-ts'] ?? '');
          const expected = createHmac('sha256', 'k3y').update(`GET /signed ${ts}`).digest('hex');
          return json(req.headers['x-signature'] === expected ? 200 : 403, { ts });
        }
        case '/digest': {
          // RFC 7616 server side for MD5 qop=auth with a fixed nonce.
          const header = String(req.headers.authorization ?? '');
          const params = Object.fromEntries([...header.matchAll(/(\w+)="?([^",]+)"?/g)].map((m) => [m[1], m[2]]));
          const md5 = (t: string) => createHash('md5').update(t).digest('hex');
          const expected = md5(`${md5('dee:api@test:pw')}:n0nce:${params.nc}:${params.cnonce}:auth:${md5(`GET:${params.uri}`)}`);
          if (header.startsWith('Digest ') && params.response === expected && params.uri === '/digest?x=1') return json(200, { ok: true });
          res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="api@test", qop="auth", nonce="n0nce", opaque="op"', 'Content-Type': 'application/json' });
          return res.end('{}');
        }
        case '/redirect':
          res.writeHead(302, { Location: '/me' });
          return res.end();
        case '/gzip': {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
          return res.end(gzipSync(JSON.stringify({ zipped: true })));
        }
        case '/upload':
          return json(200, { contentType: req.headers['content-type'], body });
        case '/slow':
          setTimeout(() => json(200, {}), 500);
          return;
        case '/oauth/token':
          return body.includes('grant_type=client_credentials') && body.includes('client_id=ci') ? json(200, { access_token: 'cc-1', token_type: 'bearer', expires_in: 60 }) : json(400, { error: 'invalid_client' });
        case '/cc':
          return json(req.headers.authorization === 'Bearer cc-1' ? 200 : 401, { auth: req.headers.authorization ?? null });
        case '/png':
          res.writeHead(200, { 'Content-Type': 'image/png' });
          return res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        default:
          return json(404, { path: url.pathname });
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  dir = await mkdtemp(join(tmpdir(), 'pigeon-cli-'));
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true });
});

let seq = 0;
const status = (expected: string): Assertion => ({ id: `t${++seq}`, enabled: true, source: 'status', path: '', operator: 'equals', expected });
const jsonEq = (path: string, expected: string): Assertion => ({ id: `t${++seq}`, enabled: true, source: 'jsonpath', path, operator: 'equals', expected });
const capture = (path: string, variable: string): Capture => ({ id: `c${++seq}`, enabled: true, source: 'jsonpath', path, variable });

function req(name: string, collectionId: string, patch: Partial<RequestDefinition>): SavedRequest {
  return { id: `r${++seq}`, collectionId, name, sortOrder: seq, createdAt: 0, updatedAt: 0, request: { ...blankRequest(patch.url ?? ''), ...patch } };
}

/** Writes a collection the way the app exports it (tests/captures in the x-pigeon extension). */
async function writeCollection(file: string, folders: Collection[], requests: SavedRequest[], extra: Record<string, unknown> = {}) {
  const doc = { ...exportPostmanCollection('root', folders, requests, 'pm'), ...extra };
  const path = join(dir, file);
  await writeFile(path, JSON.stringify(doc));
  return path;
}

async function run(args: string[], env: Record<string, string> = {}) {
  let out = '';
  let err = '';
  const sink = (fn: (s: string) => void) => new Writable({ write: (c, _e, cb) => (fn(String(c)), cb()) });
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    const code = await main(args, sink((s) => (out += s)), sink((s) => (err += s)));
    return { code, out, err };
  } finally {
    process.env = saved;
  }
}

const folder = (id: string, name: string, parentId: string | null, auth?: AuthConfig): Collection => ({ id, parentId, name, sortOrder: 0, createdAt: 0, updatedAt: 0, ...(auth ? { auth } : {}) });

describe('pigeon run', () => {
  it('runs in order, chains captures, writes reports and exits 0', async () => {
    const bearer: AuthConfig = { ...noAuth(), type: 'bearer', token: '{{token}}' };
    const path = await writeCollection(
      'flow.json',
      // Like the app's runner: folders (in order) first, then the requests at the root.
      [folder('root', 'Flow', null), folder('f0', 'Auth', 'root'), folder('f1', 'Account', 'root', bearer)],
      [
        req('Login', 'f0', { method: 'POST', url: '{{base}}/login', bodyMode: 'json', body: '{"user":"{{user}}"}', auth: noAuth(), tests: [status('200')], captures: [capture('$.token', 'token')] }),
        req('Me', 'f1', { url: '{{base}}/me', tests: [status('200'), jsonEq('$.user', 'alice')] }),
        req('Me via redirect', 'f1', { url: '{{base}}/redirect', tests: [status('200')] }),
        req('Gzip', 'root', { url: '{{base}}/gzip', auth: noAuth(), tests: [jsonEq('$.zipped', 'true')] }),
      ],
      { variable: [{ key: 'user', value: 'bob' }] },
    );
    const env = join(dir, 'env.json');
    await writeFile(env, JSON.stringify({ name: 'Local', values: [{ key: 'base', value: base, enabled: true }] }));
    const junit = join(dir, 'out.xml');
    const html = join(dir, 'out.html');
    const json = join(dir, 'out.json');

    // --var beats the collection variable "user=bob".
    const r = await run(['run', path, '-e', env, '--var', 'user=alice', '--junit', junit, '--html', html, '--json', json]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Environment: Local');
    expect(r.out).toMatch(/PASS POST {3}Login Auth/);
    expect(r.out).toMatch(/PASS GET {4}Me Account/);
    expect(r.out).toContain('✓ 4 requests: 4 passed, 0 failed, 0 errors · tests 5/5');
    expect(await readFile(junit, 'utf8')).toContain('<testsuite name="Flow" tests="4" failures="0" errors="0" skipped="0"');
    expect(await readFile(html, 'utf8')).toContain('<b class="verdict">Passed</b>');
    const results = JSON.parse(await readFile(json, 'utf8'));
    expect(results.summary).toMatchObject({ total: 4, passed: 4 });
    expect(results.steps[0].captured[0]).toMatchObject({ variable: 'token', ok: true, value: 'tok-alice' });
  });

  it('reports failures and errors with exit code 1, and --bail skips the rest', async () => {
    const path = await writeCollection(
      'fail.json',
      [folder('root', 'Fail', null)],
      [
        req('Wrong user', 'root', { url: `${base}/me`, tests: [status('200')] }),
        req('Refused', 'root', { url: 'http://127.0.0.1:1/x' }),
        req('Never', 'root', { url: `${base}/me` }),
      ],
    );
    const r = await run(['run', path, '--no-color']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('FAIL GET    Wrong user');
    expect(r.out).toContain('✗ Status Code equals 200 — actual 401');
    expect(r.out).toMatch(/ERR {2}GET {4}Refused\n {7}ECONNREFUSED: /);
    expect(r.out).toContain('✗ 3 requests: 1 passed, 1 failed, 1 errors');

    const bail = await run(['run', path, '--bail', '-q']);
    expect(bail.code).toBe(1);
    expect(bail.out.trim().split('\n')).toHaveLength(1);
    expect(bail.out).toContain('0 passed, 1 failed, 0 errors, 2 skipped');
  });

  it('runs one folder, fetches client-credentials tokens and reads secrets from PIGEON_VAR_*', async () => {
    const oauth: AuthConfig = {
      ...noAuth(),
      type: 'oauth2',
      oauth2: { grantType: 'client_credentials', authUrl: '', tokenUrl: '{{base}}/oauth/token', clientId: 'ci', clientSecret: '{{secret}}', scope: '', audience: '', usePkce: false, clientAuth: 'body' },
    };
    const path = await writeCollection(
      'nested.json',
      [folder('root', 'Nested', null), folder('a', 'Admin', 'root'), folder('b', 'Machine', 'a', oauth)],
      [req('Outside', 'root', { url: '{{base}}/nope' }), req('Token call', 'b', { url: '{{base}}/cc', tests: [status('200')] }), req('Token reuse', 'b', { url: '{{base}}/cc', tests: [status('200')] })],
    );
    const r = await run(['run', path, '--folder', 'admin/machine', '--var', `base=${base}`], { PIGEON_VAR_secret: 's' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('Nested / admin/machine');
    expect(r.out).not.toContain('Outside');
    expect(r.out).toContain('✓ 2 requests: 2 passed');

    const missing = await run(['run', path, '--folder', 'Nope']);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain('Folder "Nope" not found in Nested');
  });

  it('runs once per data row; data values override the environment and show in reports', async () => {
    const path = await writeCollection(
      'data.json',
      [folder('root', 'Data', null)],
      [req('Login', 'root', { method: 'POST', url: '{{base}}/login', bodyMode: 'json', body: '{"user":"{{user}}"}', tests: [jsonEq('$.token', 'tok-{{expected}}')] })],
    );
    const csv = join(dir, 'users.csv');
    await writeFile(csv, 'user,expected\nalice,alice\nbob,bob\ncarol,wrong\n');
    const junit = join(dir, 'data.xml');
    const r = await run(['run', path, '--var', `base=${base}`, '--var', 'user=env-user', '-d', csv, '--junit', junit, '--no-color']);
    expect(r.err).toBe('');
    expect(r.code).toBe(1);
    expect(r.out).toContain('3 iterations · data: 3 rows (user, expected)');
    expect(r.out).toContain('PASS POST   Login #1');
    expect(r.out).toContain('PASS POST   Login #2');
    expect(r.out).toContain('FAIL POST   Login #3');
    expect(r.out).toContain('✗ 3 requests: 2 passed, 1 failed');
    expect(await readFile(junit, 'utf8')).toContain('name="Login [iteration 3]"');

    // -n beats the row count; the last row repeats.
    const json = join(dir, 'rows.json');
    await writeFile(json, JSON.stringify([{ user: 'alice', expected: 'alice' }]));
    const more = await run(['run', path, '--var', `base=${base}`, '--data', json, '-n', '2', '-q']);
    expect(more.code).toBe(0);
    expect(more.out).toContain('2 requests: 2 passed');

    const bad = join(dir, 'bad.csv');
    await writeFile(bad, 'a,a\n1,2\n');
    const badRun = await run(['run', path, '-d', bad]);
    expect(badRun.code).toBe(2);
    expect(badRun.err).toContain('bad.csv: Column "a" appears twice');
  });

  it('keeps cookies between requests, including ones set by a redirect; --no-cookies turns it off', async () => {
    const path = await writeCollection(
      'cookies.json',
      [folder('root', 'Cookies', null)],
      [
        req('Login', 'root', { method: 'POST', url: '{{base}}/session/login', tests: [jsonEq('$.session', 's-42')] }),
        req('Me', 'root', { url: '{{base}}/session/me', tests: [status('200')] }),
      ],
    );
    const on = await run(['run', path, '--var', `base=${base}`, '-q']);
    expect(on.code).toBe(0);
    expect(on.out).toContain('2 requests: 2 passed');
    const off = await run(['run', path, '--var', `base=${base}`, '--no-cookies', '-q']);
    expect(off.code).toBe(1);
    expect(off.out).toContain('0 passed, 2 failed');
  });

  it('runs pre-request scripts: signs requests, sets variables for later requests, stops on script errors', async () => {
    const path = await writeCollection(
      'scripts.json',
      [folder('root', 'Scripts', null)],
      [
        req('Signed', 'root', {
          url: '{{base}}/signed',
          tests: [status('200')],
          preRequestScript: [
            "const ts = String(Date.now());",
            "pm.request.headers.upsert({ key: 'X-Ts', value: ts });",
            "pm.request.headers.upsert({ key: 'X-Signature', value: CryptoJS.HmacSHA256('GET /signed ' + ts, pm.variables.get('key')).toString() });",
            "pm.environment.set('user', 'alice');",
            "console.log('signed at', ts.length, 'digits');",
          ].join('\n'),
        }),
        req('Uses script variable', 'root', { method: 'POST', url: '{{base}}/login', bodyMode: 'json', body: '{"user":"{{user}}"}', tests: [jsonEq('$.token', 'tok-alice')] }),
        req('Broken', 'root', { url: '{{base}}/me', preRequestScript: 'null.boom' }),
      ],
    );
    const r = await run(['run', path, '--var', `base=${base}`, '--var', 'key=k3y', '--no-color']);
    expect(r.out).toContain('PASS GET    Signed');
    expect(r.out).toContain('› signed at 13 digits');
    expect(r.out).toContain('PASS POST   Uses script variable');
    expect(r.out).toMatch(/ERR {2}GET {4}Broken\n {7}PRE_REQUEST_SCRIPT: TypeError: /);
    expect(r.code).toBe(1);
  });

  it('answers Digest challenges', async () => {
    const digest: AuthConfig = { ...noAuth(), type: 'digest', username: 'dee', password: '{{pw}}' };
    const path = await writeCollection('digest.json', [folder('root', 'Digest', null)], [req('Digest', 'root', { url: '{{base}}/digest?x=1', auth: digest, tests: [status('200')] })]);
    const ok = await run(['run', path, '--var', `base=${base}`, '--var', 'pw=pw', '-q']);
    expect(ok.code).toBe(0);
    const bad = await run(['run', path, '--var', `base=${base}`, '--var', 'pw=wrong', '-q']);
    expect(bad.out).toContain('1 failed');
  });

  it('load-tests one request and applies thresholds', async () => {
    const path = await writeCollection(
      'load.json',
      [folder('root', 'Load', null), folder('f', 'Auth', 'root')],
      [req('Login', 'f', { method: 'POST', url: '{{base}}/login', bodyMode: 'json', body: '{"user":"u{{$randomInt}}"}', tests: [status('200')] }), req('Me', 'root', { url: '{{base}}/me' })],
    );
    const json = join(dir, 'load.json.out');
    const ok = await run(['load', path, '--var', `base=${base}`, '-r', 'auth/login', '-u', '4', '--duration', '1', '--p95', '1000', '--max-errors', '1', '--json', json, '--no-color']);
    expect(ok.err).toBe('');
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('Load test: POST Login');
    expect(ok.out).toMatch(/✓ \d+ requests in /);
    expect(ok.out).toContain('✓ p95 < 1000 ms');
    const results = JSON.parse(await readFile(json, 'utf8'));
    expect(results.total).toBeGreaterThan(10);
    expect(results.statuses).toEqual([{ status: '200', count: results.total }]);

    // /me answers 401 without a token: every request fails the error threshold.
    const bad = await run(['load', path, '--var', `base=${base}`, '-r', 'Me', '-u', '2', '--duration', '1', '--max-errors', '1', '-q']);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('✗ errors < 1% (100.00%)');

    expect((await run(['load', path, '-r', 'Nope'])).err).toContain('Request "Nope" not found');
    expect((await run(['load', path])).err).toContain('load needs --request');
    expect((await run(['run', path, '-u', '3'])).err).toContain('-u is only for "load"');
  });

  it('runs a workspace folder (Git format) with an environment from it', async () => {
    const ws = join(dir, 'ws');
    const collections = [folder('wsroot', 'Folder WS', null), folder('wsf', 'Auth', 'wsroot')];
    const requests = [
      req('Login', 'wsf', { method: 'POST', url: '{{base}}/login', bodyMode: 'json', body: '{"user":"{{user}}"}', tests: [jsonEq('$.token', 'tok-alice')] }),
    ];
    const env: Environment = { id: 'e1', name: 'Local', color: '', sortOrder: 1, createdAt: 0, updatedAt: 0, variables: [{ id: 'v', key: 'base', value: base, enabled: true, isSecret: false }, { id: 'u', key: 'user', value: 'alice', enabled: true, isSecret: true }] };
    for (const f of toFolderFiles('wsroot', collections, requests, [env])) {
      await mkdir(join(ws, f.path, '..'), { recursive: true });
      await writeFile(join(ws, f.path), f.content);
    }
    // The secret "user" is empty in the file; CI passes it in.
    const r = await run(['run', ws, '-e', join(ws, 'environments/local.env.json'), '--no-color'], { PIGEON_VAR_user: 'alice' });
    expect(r.err).toBe('');
    expect(r.out).toContain('Folder WS');
    expect(r.out).toContain('Environment: Local');
    expect(r.out).toContain('PASS POST   Login Auth');
    expect(r.code).toBe(0);
    expect((await run(['run', dir])).err).toContain('collection.json: missing');
  });

  it('runs gRPC requests (schema from .proto files) with tests on the status code and message', async () => {
    const grpcJs = await import('../server/node_modules/@grpc/grpc-js/build/src/index.js');
    const protobufMod = (await import('../server/node_modules/protobufjs/index.js')).default;
    const protoPath = join(dir, 'greet.proto');
    await writeFile(protoPath, 'syntax = "proto3"; package g; message Req { string name = 1; } message Rep { string text = 1; } service Greeter { rpc Hello(Req) returns (Rep); }');
    const root = await new protobufMod.Root().load(protoPath);
    const Req = root.lookupType('g.Req');
    const Rep = root.lookupType('g.Rep');
    const server = new grpcJs.Server();
    server.addService(
      {
        Hello: {
          path: '/g.Greeter/Hello',
          requestStream: false,
          responseStream: false,
          requestSerialize: (o: object) => Buffer.from(Req.encode(Req.fromObject(o)).finish()),
          requestDeserialize: (b: Buffer) => Req.toObject(Req.decode(b)),
          responseSerialize: (o: object) => Buffer.from(Rep.encode(Rep.fromObject(o)).finish()),
          responseDeserialize: (b: Buffer) => Rep.toObject(Rep.decode(b)),
        },
      },
      {
        Hello: (call: { request: { name?: string }; metadata: { get(k: string): unknown[] } }, cb: (e: unknown, v?: object) => void) =>
          call.request.name === 'nobody' ? cb({ code: 5, details: 'unknown person' }) : cb(null, { text: `hi ${call.request.name} (${String(call.metadata.get('x-team')[0])})` }),
      } as never,
    );
    const port = await new Promise<number>((resolve, reject) => server.bindAsync('127.0.0.1:0', grpcJs.ServerCredentials.createInsecure(), (e: Error | null, p: number) => (e ? reject(e) : resolve(p))));
    try {
      const grpcReq = (name: string, who: string) =>
        req(name, 'root', {
          protocol: 'grpc',
          url: '{{grpcHost}}',
          bodyMode: 'json',
          body: JSON.stringify({ name: who }),
          headers: [{ id: 'm', key: 'x-team', value: 'api', enabled: true }],
          grpc: { service: 'g.Greeter', method: 'Hello', protoFiles: [protoPath] },
          tests: [status('0'), jsonEq('$.text', `hi ${who} (api)`)],
        });
      const path = await writeCollection('grpc.json', [folder('root', 'gRPC', null)], [grpcReq('Hello Ada', 'ada'), grpcReq('Unknown', 'nobody')]);
      const r = await run(['run', path, '--var', `grpcHost=grpc://127.0.0.1:${port}`, '--no-color']);
      expect(r.err).toBe('');
      expect(r.out).toContain('PASS GET    Hello Ada');
      expect(r.out).toContain('FAIL GET    Unknown');
      expect(r.out).toContain('✗ Status Code equals 0 — actual 5');
      expect(r.code).toBe(1);
    } finally {
      server.forceShutdown();
    }
  });

  it('load-tests a gRPC request (statuses by gRPC code name)', async () => {
    const srv = await startTestGrpcServer();
    try {
      const say = (name: string, who: string) =>
        req(name, 'root', { protocol: 'grpc', url: srv.url, bodyMode: 'json', body: JSON.stringify({ name: who }), grpc: { service: 'test.v1.Echo', method: 'Say' }, tests: [status('0')] });
      const path = await writeCollection('grpc-load.json', [folder('root', 'GL', null)], [say('Say', 'ada'), say('Missing', 'missing')]);
      const ok = await run(['load', path, '-r', 'Say', '-u', '3', '--duration', '1', '--max-errors', '1', '--no-color']);
      expect(ok.err).toBe('');
      expect(ok.out).toContain('Load test: gRPC Say');
      expect(ok.out).toMatch(/status {3}OK: \d+/);
      expect(ok.code).toBe(0);
      const bad = await run(['load', path, '-r', 'Missing', '-u', '2', '--duration', '1', '--max-errors', '1', '-q']);
      expect(bad.out).toMatch(/status {3}NOT_FOUND: \d+/);
      expect(bad.code).toBe(1);
    } finally {
      await srv.close();
    }
  });

  it('explains bad input with exit code 2', async () => {
    expect((await run(['run', join(dir, 'missing.json')])).err).toMatch(/Cannot read collection .*ENOENT/);
    const bad = join(dir, 'bad.json');
    await writeFile(bad, '{"info":{}}');
    const r = await run(['run', bad]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('Not a Postman collection');
  });
});

describe('sendNode', () => {
  const prepared = (url: string, extra = {}) => ({ method: 'GET' as const, url, headers: [] as Array<[string, string]>, body: null, timeoutMs: 2000, followRedirects: true, verifySsl: true, unresolved: [], ...extra });

  it('sends multipart bodies with a boundary', async () => {
    const res = await sendNode(
      prepared(`${base}/upload`, {
        method: 'POST',
        multipart: [
          { name: 'note', value: 'hi' },
          { name: 'file', fileName: 'a.txt', contentType: 'text/plain', dataBase64: Buffer.from('file-data').toString('base64') },
        ],
      }),
    );
    const echo = JSON.parse(res.body);
    expect(echo.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(echo.body).toContain('name="note"\r\n\r\nhi');
    expect(echo.body).toContain('filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nfile-data');
  });

  it('returns binary bodies as base64 and honours followRedirects=false', async () => {
    const png = await sendNode(prepared(`${base}/png`));
    expect(png).toMatchObject({ isBase64: true, body: 'iVBORw==', sizeBytes: 4 });
    const redirect = await sendNode(prepared(`${base}/redirect`, { followRedirects: false }));
    expect(redirect.status).toBe(302);
    expect(redirect.headers.find((h) => h.key.toLowerCase() === 'location')?.value).toBe('/me');
  });

  it('times out', async () => {
    await expect(sendNode(prepared(`${base}/slow`, { timeoutMs: 100 }))).rejects.toMatchObject({ code: 'TIMEOUT' });
  });
});

describe('pigeon mock', () => {
  it('serves examples from an exported collection', async () => {
    const examples = [
      { id: 'e1', name: 'Two pets', status: 200, headers: [{ key: 'Content-Type', value: 'application/json' }], body: '[{"id":1},{"id":2}]' },
      { id: 'e2', name: 'Down', status: 503, headers: [], body: 'maintenance' },
    ];
    const path = await writeCollection(
      'mock.json',
      [folder('root', 'Mocked', null)],
      [req('List', 'root', { url: '{{baseUrl}}/pets', examples }), req('One', 'root', { url: '{{baseUrl}}/pets/{{id}}' })],
    );
    let log = '';
    const server = await mock({ collection: path, port: 0, host: '127.0.0.1', quiet: false, color: false }, new Writable({ write: (c, _e, cb) => ((log += String(c)), cb()) }));
    try {
      expect(log).toMatch(/Mock server for Mocked listening on http:\/\/127\.0\.0\.1:\d+/);
      expect(log).toContain('GET    /pets  2 examples');
      expect(log).toContain('GET    /pets/:id  no examples');

      const ok = await fetch(`${server.url}/pets?x=1`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('x-mock-example')).toBe('Two pets');
      expect(ok.headers.get('access-control-allow-origin')).toBe('*');
      expect(await ok.json()).toEqual([{ id: 1 }, { id: 2 }]);

      const down = await fetch(`${server.url}/pets`, { headers: { 'x-mock-response-code': '503' } });
      expect([down.status, await down.text()]).toEqual([503, 'maintenance']);

      expect((await fetch(`${server.url}/pets/3`)).status).toBe(501);
      expect((await fetch(`${server.url}/nothing`)).status).toBe(404);
      expect(log).toContain('GET /pets?x=1 → 200 List → Two pets');
    } finally {
      await server.close();
    }
  });
});

