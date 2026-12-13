import { createServer, type Server } from 'node:http';
import { WebSocketServer } from 'ws';
import { buildSchema, graphql } from 'graphql';
import { createHash } from 'node:crypto';

/** Mock OAuth 2.0 provider: auto-approves sign-in, checks PKCE, issues 60 s tokens. */
const oauthCodes = new Map<string, { challenge: string | null; redirectUri: string }>();
const oauthTokens = new Set<string>();
let oauthSeq = 0;
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function issueToken(): Record<string, unknown> {
  const access = `at-${++oauthSeq}`;
  oauthTokens.add(access);
  return { access_token: access, token_type: 'bearer', expires_in: 60, refresh_token: `rt-${oauthSeq}` };
}

const gqlSchema = buildSchema(`
  type User { id: Int!, name: String! }
  type Query { hello(name: String): String!, user(id: Int!): User }
`);
const gqlRoot = {
  hello: ({ name }: { name?: string }) => `Hello ${name ?? 'world'}`,
  user: ({ id }: { id: number }) => (id === 1 ? { id: 1, name: 'Ayşe' } : null),
};

export const ECHO_PORT = 4010;
export const ECHO = `http://localhost:${ECHO_PORT}`;
export const WS_ECHO = `ws://localhost:${ECHO_PORT}/ws`;

/**
 * Hermetic target for E2E tests:
 *   /delay/:ms   → waits, then echoes
 *   /status/:n   → responds with that status
 *   anything else → JSON echo of method, path, query, headers and body
 */
export function startEchoServer(): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/sse')) {
      // Three SSE events, 150 ms apart.
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      let n = 0;
      const t = setInterval(() => {
        n++;
        res.write(`id: ${n}\nevent: tick\ndata: {"n":${n}}\n\n`);
        if (n === 3) {
          clearInterval(t);
          res.end();
        }
      }, 150);
      req.on('close', () => clearInterval(t));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', ECHO);
      if (url.pathname === '/digest') {
        const header = String(req.headers.authorization ?? '');
        const p = Object.fromEntries([...header.matchAll(/(\w+)="?([^",]+)"?/g)].map((m) => [m[1], m[2]]));
        const md5 = (t: string) => createHash('md5').update(t).digest('hex');
        const expected = md5(`${md5('e2e:test@echo:secret')}:abc123:${p.nc}:${p.cnonce}:auth:${md5(`${req.method}:${p.uri}`)}`);
        if (p.response && p.response === expected) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ authenticated: true }));
        } else {
          res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="test@echo", qop="auth", nonce="abc123"', 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ authenticated: false }));
        }
        return;
      }
      if (url.pathname === '/set-cookie') {
        // Like a login form: sets the session on a redirect.
        res.writeHead(302, { Location: '/after-login', 'Set-Cookie': `sid=${url.searchParams.get('v') ?? 'e2e'}; Path=/; HttpOnly` });
        res.end();
        return;
      }
      if (url.pathname === '/oauth/authorize') {
        const code = `code-${++oauthSeq}`;
        const redirectUri = url.searchParams.get('redirect_uri') ?? '';
        oauthCodes.set(code, { challenge: url.searchParams.get('code_challenge'), redirectUri });
        const back = new URL(redirectUri);
        back.searchParams.set('code', code);
        back.searchParams.set('state', url.searchParams.get('state') ?? '');
        res.writeHead(302, { Location: back.toString() });
        res.end();
        return;
      }
      if (url.pathname === '/oauth/token') {
        const p = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        const fail = (error: string) => {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error }));
        };
        if (p.get('client_id') !== 'e2e-client') return fail('invalid_client');
        const grant = p.get('grant_type');
        if (grant === 'authorization_code') {
          const entry = oauthCodes.get(p.get('code') ?? '');
          oauthCodes.delete(p.get('code') ?? '');
          if (!entry || entry.redirectUri !== p.get('redirect_uri')) return fail('invalid_grant');
          if (entry.challenge && b64url(createHash('sha256').update(p.get('code_verifier') ?? '').digest()) !== entry.challenge) return fail('invalid_grant');
        } else if (grant !== 'client_credentials' && grant !== 'refresh_token') {
          return fail('unsupported_grant_type');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(issueToken()));
        return;
      }
      if (url.pathname === '/oauth/me') {
        const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
        res.writeHead(oauthTokens.has(token) ? 200 : 401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(oauthTokens.has(token) ? { user: 'e2e', token } : { error: 'unauthorized' }));
        return;
      }
      if (url.pathname === '/graphql') {
        const { query, variables, operationName } = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        void graphql({ schema: gqlSchema, source: query, rootValue: gqlRoot, variableValues: variables, operationName }).then((result) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        });
        return;
      }
      const reply = () => {
        const status = /^\/status\/(\d{3})$/.exec(url.pathname)?.[1];
        res.writeHead(status ? Number(status) : 200, { 'Content-Type': 'application/json', 'X-Echo': 'yes' });
        res.end(
          JSON.stringify({
            method: req.method,
            path: url.pathname,
            query: Object.fromEntries(url.searchParams),
            headers: req.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            id: Math.floor(Math.random() * 1e9),
          }),
        );
      };
      const delay = /^\/delay\/(\d+)$/.exec(url.pathname)?.[1];
      if (delay) setTimeout(reply, Number(delay));
      else reply();
    });
  });
  // WebSocket echo on /ws: replies "echo: <message>".
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (socket) => socket.on('message', (data) => socket.send(`echo: ${data.toString()}`)));
  return new Promise((resolve) => server.listen(ECHO_PORT, '127.0.0.1', () => resolve(server)));
}
