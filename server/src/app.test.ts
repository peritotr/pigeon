import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

let target: Server;
let targetUrl: string;
const servers: Server[] = [];

beforeAll(async () => {
  target = createServer((_req, res) => res.end('hello'));
  targetUrl = await listen(target);
});
afterAll(() => {
  target.close();
  servers.forEach((s) => s.close());
});

async function start(config: Parameters<typeof createApp>[0]) {
  const server = createServer(createApp(config));
  servers.push(server);
  return listen(server);
}

const proxy = (base: string, url: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/proxy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ requestId: Math.random().toString(36), method: 'GET', url, headers: {} }),
  });

describe('proxy access token', () => {
  it('rejects requests without the token and accepts the right one', async () => {
    const base = await start({ proxyToken: 's3cret' });
    const health = await (await fetch(`${base}/api/health`)).json();
    expect(health).toMatchObject({ ok: true, tokenRequired: true });

    const missing = await proxy(base, targetUrl);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ code: 'PROXY_UNAUTHORIZED' });
    expect((await proxy(base, targetUrl, { 'x-proxy-token': 'nope' })).status).toBe(401);

    const ok = await proxy(base, targetUrl, { 'x-proxy-token': 's3cret' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ status: 200, body: 'hello' });
  });
});

describe('private target blocking', () => {
  it('refuses loopback targets by IP and by name', async () => {
    const base = await start({ blockPrivate: true });
    for (const url of [targetUrl, targetUrl.replace('127.0.0.1', 'localhost')]) {
      const res = await proxy(base, url);
      expect(res.status, url).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'BLOCKED_ADDRESS' });
    }
  });
  it('allows loopback when the guard is off (local development)', async () => {
    const base = await start({});
    expect(await (await proxy(base, targetUrl)).json()).toMatchObject({ status: 200 });
  });
});
