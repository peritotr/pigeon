import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT ?? process.env.PROXY_PORT ?? 3001);
// The proxy can reach any URL, so by default it only listens on loopback.
const HOST = process.env.HOST ?? '127.0.0.1';
const truthy = (v: string | undefined) => v === '1' || v === 'true' || v === 'yes';

const app = createApp({
  proxyToken: process.env.PROXY_TOKEN || undefined,
  blockPrivate: truthy(process.env.PROXY_BLOCK_PRIVATE),
  corsOrigin: process.env.CORS_ORIGIN || undefined, // e.g. http://localhost:5173 when not using Vite's proxy
  staticDir: process.env.STATIC_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist'),
});

app.listen(PORT, HOST, () => {
  const flags = [process.env.PROXY_TOKEN ? 'token required' : null, truthy(process.env.PROXY_BLOCK_PRIVATE) ? 'private targets blocked' : null].filter(Boolean);
  console.log(`[proxy] http://${HOST}:${PORT}  (POST /api/proxy)${flags.length ? `  [${flags.join(', ')}]` : ''}`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !process.env.PROXY_TOKEN) {
    console.warn('[proxy] Listening beyond loopback without PROXY_TOKEN: anyone who can reach this port can use the proxy.');
  }
});
