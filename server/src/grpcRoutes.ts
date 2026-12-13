import dns from 'node:dns/promises';
import net from 'node:net';
import express from 'express';
import { describeGrpc, GrpcClientError, invokeGrpc, openGrpcStream, type AddressGuard, type GrpcCall, type GrpcStream } from './grpcClient.js';
import { BlockedAddressError, isBlockedAddress } from './security.js';
import type { ErrorPayload } from './types.js';

/** Refuses hosts that resolve to private/reserved addresses (PROXY_BLOCK_PRIVATE). */
const privateGuard: AddressGuard = async (host) => {
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  const bad = addresses.find((a) => isBlockedAddress(a.address));
  if (bad) throw new BlockedAddressError(host, bad.address);
};

function sendError(res: express.Response, e: unknown) {
  if (e instanceof BlockedAddressError) {
    const body: ErrorPayload = { kind: 'invalid_request', code: 'BLOCKED_ADDRESS', message: e.message };
    return void res.status(403).json(body);
  }
  if (e instanceof GrpcClientError) {
    const body = { kind: e.kind, code: e.code, message: e.message };
    return void res.status(e.kind === 'invalid_request' ? 400 : 502).json(body);
  }
  res.status(500).json({ kind: 'internal', code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) });
}

/**
 * gRPC for the browser: `POST /grpc/describe` and `POST /grpc/invoke`. Schemas come from server
 * reflection only, and TLS uses the system roots: file paths would name files on this server.
 */
export function createGrpcRouter(opts: { blockPrivate?: boolean }) {
  const router = express.Router();
  const guard = opts.blockPrivate ? privateGuard : undefined;
  const clean = (body: Partial<GrpcCall>) => {
    if (body.protoFiles?.length) throw new GrpcClientError('The proxy cannot read file paths; send the .proto contents (protoSources) instead');
    if (typeof body.url !== 'string') throw new GrpcClientError('url is required');
    const { tls: _tls, protoFiles: _p, importPaths: _i, ...rest } = body;
    const sources = Array.isArray(body.protoSources)
      ? body.protoSources.filter((x): x is { name: string; content: string } => !!x && typeof x.name === 'string' && typeof x.content === 'string').slice(0, 200)
      : [];
    return { ...rest, protoSources: sources };
  };

  router.post('/grpc/describe', async (req, res) => {
    try {
      const target = clean(req.body as Partial<GrpcCall>);
      res.json({ services: await describeGrpc({ url: target.url as string, protoSources: target.protoSources, verifySsl: target.verifySsl, timeoutMs: Math.min(target.timeoutMs ?? 15_000, 60_000) }, guard) });
    } catch (e) {
      sendError(res, e);
    }
  });

  router.post('/grpc/invoke', async (req, res) => {
    const ctrl = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ctrl.abort();
    });
    try {
      const body = clean(req.body as Partial<GrpcCall>);
      if (typeof body.service !== 'string' || typeof body.method !== 'string' || !Array.isArray(body.messages)) throw new GrpcClientError('service, method and messages are required');
      const call: GrpcCall = {
        url: body.url as string,
        service: body.service,
        method: body.method,
        messages: body.messages.map(String),
        metadata: Array.isArray(body.metadata) ? body.metadata.filter((m): m is [string, string] => Array.isArray(m) && m.length === 2).map(([k, v]) => [String(k), String(v)]) : [],
        protoSources: body.protoSources,
        verifySsl: body.verifySsl,
        timeoutMs: Math.min(body.timeoutMs ?? 30_000, 10 * 60_000),
      };
      res.json(await invokeGrpc(call, { guard, signal: ctrl.signal }));
    } catch (e) {
      if (!res.headersSent) sendError(res, e);
    }
  });
  // Interactive streams: open = an SSE response carrying the events; send / end by request id.
  const streams = new Map<string, GrpcStream>();
  router.post('/grpc/stream/open', async (req, res) => {
    let id = '';
    try {
      const body = clean(req.body as Partial<GrpcCall>);
      if (typeof body.requestId !== 'string' || !body.requestId || typeof body.service !== 'string' || typeof body.method !== 'string') throw new GrpcClientError('requestId, service and method are required');
      id = body.requestId;
      const call: GrpcCall = {
        url: body.url as string,
        service: body.service,
        method: body.method,
        messages: Array.isArray(body.messages) ? body.messages.map(String) : [],
        metadata: Array.isArray(body.metadata) ? body.metadata.filter((m): m is [string, string] => Array.isArray(m) && m.length === 2).map(([k, v]) => [String(k), String(v)]) : [],
        protoSources: body.protoSources,
        verifySsl: body.verifySsl,
      };
      const stream = await openGrpcStream(
        call,
        (e) => {
          if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
          res.write(`event: ${e.kind}\ndata: ${JSON.stringify(e)}\n\n`);
        },
        { guard },
      );
      streams.set(id, stream);
      if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`event: opened\ndata: ${JSON.stringify({ kind: 'opened' })}\n\n`);
      res.on('close', () => {
        if (streams.get(id) === stream) {
          stream.cancel();
          streams.delete(id);
        }
      });
      await stream.done;
      streams.delete(id);
      res.end();
    } catch (e) {
      if (id) streams.delete(id);
      if (!res.headersSent) sendError(res, e);
      else res.end();
    }
  });
  router.post('/grpc/stream/send', (req, res) => {
    const { requestId, message } = (req.body ?? {}) as { requestId?: string; message?: string };
    const stream = typeof requestId === 'string' ? streams.get(requestId) : undefined;
    try {
      if (!stream) throw new GrpcClientError('The stream is not open (or its request side was ended)');
      stream.send(String(message ?? '{}'));
      res.json({ ok: true });
    } catch (e) {
      sendError(res, e);
    }
  });
  router.post('/grpc/stream/end', (req, res) => {
    const { requestId } = (req.body ?? {}) as { requestId?: string };
    const stream = typeof requestId === 'string' ? streams.get(requestId) : undefined;
    stream?.end();
    res.json({ ok: !!stream });
  });
  return router;
}
