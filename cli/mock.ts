import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { handleMock, type MockRoute } from '../src/lib/mock';

const MAX_BODY_BYTES = 10 * 1024 * 1024;

export interface MockServer {
  url: string;
  close(): Promise<void>;
}

/** Serves `routes()` (re-read per request) on host:port; `log` gets one line per request. */
export function startMockServer(routes: () => MockRoute[], port: number, host: string, log?: (line: string, status: number) => void): Promise<MockServer> {
  const server = http.createServer((req, res) => {
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) req.destroy();
    });
    req.on('end', () => {
      const result = handleMock(routes(), { method: req.method ?? 'GET', path: req.url ?? '/', headers: req.headers });
      const headers: Record<string, string | string[]> = {};
      for (const h of result.headers) {
        const prev = headers[h.key];
        headers[h.key] = prev === undefined ? h.value : Array.isArray(prev) ? [...prev, h.value] : [prev, h.value];
      }
      res.writeHead(result.status, headers);
      res.end(result.body);
      log?.(`${req.method} ${req.url} → ${result.status}${result.matched ? ` ${result.matched}` : ''}`, result.status);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address() as AddressInfo;
      const shownHost = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address;
      resolve({ url: `http://${shownHost}:${addr.port}`, close: () => new Promise<void>((r) => server.close(() => r())) });
    });
  });
}
