import { existsSync } from 'node:fs';
import express from 'express';
import path from 'node:path';
import { createGrpcRouter } from './grpcRoutes.js';
import { createProxyRouter } from './proxy.js';
import { tokenMatches } from './security.js';
import type { ErrorPayload } from './types.js';

export interface AppConfig {
  /** When set, /api/proxy requires `X-Proxy-Token: <token>`. */
  proxyToken?: string;
  /** Refuse private / loopback / link-local targets. */
  blockPrivate?: boolean;
  /** Allowed browser origin when the UI is served from elsewhere. */
  corsOrigin?: string;
  /** Built frontend to serve (production). */
  staticDir?: string;
}

export function createApp(config: AppConfig = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '50mb' }));

  if (config.corsOrigin) {
    const origin = config.corsOrigin;
    app.use((req, res, next) => {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Proxy-Token');
      if (req.method === 'OPTIONS') return void res.sendStatus(204);
      next();
    });
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, tokenRequired: !!config.proxyToken, blockPrivate: !!config.blockPrivate });
  });

  if (config.proxyToken) {
    const token = config.proxyToken;
    app.use(['/api/proxy', '/api/grpc'], (req, res, next) => {
      if (tokenMatches(token, req.get('x-proxy-token'))) return next();
      const body: ErrorPayload = {
        kind: 'invalid_request',
        code: 'PROXY_UNAUTHORIZED',
        message: 'This proxy requires an access token. Set it in Settings → Web proxy token.',
      };
      res.status(401).json(body);
    });
  }
  app.use('/api', createProxyRouter({ blockPrivate: config.blockPrivate }));
  app.use('/api', createGrpcRouter({ blockPrivate: config.blockPrivate }));

  // In production the same server also serves the built frontend.
  if (config.staticDir && existsSync(path.join(config.staticDir, 'index.html'))) {
    const dir = config.staticDir;
    app.use(express.static(dir));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dir, 'index.html')));
  }

  app.use((err: Error & { type?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const kind = err.type === 'entity.parse.failed' ? 'invalid_request' : 'internal';
    res.status(kind === 'invalid_request' ? 400 : 500).json({ kind, code: kind === 'invalid_request' ? 'INVALID_REQUEST' : 'INTERNAL', message: err.message });
  });
  return app;
}
