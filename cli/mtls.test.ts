import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendNode } from './nodeHttp';

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let dir = '';
let server: https.Server;
let url = '';

/** A throwaway CA, a localhost server certificate and a client certificate, made with openssl. */
function makePki() {
  dir = mkdtempSync(join(tmpdir(), 'pigeon-mtls-'));
  const run = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '1', '-subj', '/CN=Test CA');
  writeFileSync(join(dir, 'server.ext'), 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n');
  run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=localhost');
  run('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.pem', '-days', '1', '-extfile', 'server.ext');
  writeFileSync(join(dir, 'client.ext'), 'extendedKeyUsage=clientAuth\n');
  run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'client.key', '-out', 'client.csr', '-subj', '/CN=pigeon test');
  run('x509', '-req', '-in', 'client.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'client.pem', '-days', '1', '-extfile', 'client.ext');
}

beforeAll(async () => {
  if (!hasOpenssl) return;
  makePki();
  const read = (f: string) => readFileSync(join(dir, f));
  server = https.createServer({ key: read('server.key'), cert: read('server.pem'), ca: read('ca.pem'), requestCert: true, rejectUnauthorized: true }, (req, res) => {
    const peer = (req.socket as import('node:tls').TLSSocket).getPeerCertificate();
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`hello ${peer.subject?.CN}`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `https://localhost:${(server.address() as AddressInfo).port}/`;
}, 60_000);

afterAll(async () => {
  if (!hasOpenssl) return;
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const request = (tls?: Parameters<typeof sendNode>[0]['tls']) =>
  sendNode({ method: 'GET', url, headers: [], body: null, timeoutMs: 5000, followRedirects: true, verifySsl: true, unresolved: [], ...(tls ? { tls } : {}) });

describe.skipIf(!hasOpenssl)('CLI mutual TLS', () => {
  it('presents the client certificate and trusts the extra CA', async () => {
    const res = await request({ caFiles: [join(dir, 'ca.pem')], clientCert: { certFile: join(dir, 'client.pem'), keyFile: join(dir, 'client.key') } });
    expect([res.status, res.body]).toEqual([200, 'hello pigeon test']);
  });

  it('fails without the CA or the client certificate', async () => {
    await expect(request()).rejects.toMatchObject({ code: 'TLS_ERROR' });
    await expect(request({ caFiles: [join(dir, 'ca.pem')] })).rejects.toBeTruthy();
    await expect(request({ caFiles: [join(dir, 'missing.pem')] })).rejects.toMatchObject({ code: 'TLS_CONFIG' });
  });
});
