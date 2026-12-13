/** Shared gRPC request/response mapping (app, web proxy client and CLI). */
import type { HttpResponsePayload } from '../types/http';
import type { GrpcConfig } from '../types/workspace';
import type { GrpcCallPayload, GrpcCallResult } from './platform/types';
import type { PreparedRequest } from './requestBuilder';

/** gRPC status codes by number. */
export const GRPC_CODES = ['OK', 'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS', 'UNAUTHENTICATED'];

export class GrpcMessageError extends Error {}

/** Body text → messages. Client-streaming methods take a JSON array (one element per message). */
export function grpcMessages(body: string, cfg: GrpcConfig | undefined): string[] {
  const text = body.trim() || '{}';
  if (!cfg?.clientStreaming) return [text];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new GrpcMessageError(`The message is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  return Array.isArray(parsed) ? parsed.map((m) => JSON.stringify(m)) : [text];
}

/** Prepared HTTP-style request (URL, headers as metadata, body as message) → adapter payload. */
export function grpcPayload(requestId: string, prepared: PreparedRequest, cfg: GrpcConfig): GrpcCallPayload {
  if (!cfg.service || !cfg.method) throw new GrpcMessageError('Choose a service and method first (Load Services or Import .proto)');
  return {
    requestId,
    url: prepared.url,
    service: cfg.service,
    method: cfg.method,
    messages: grpcMessages(prepared.body ?? '', cfg),
    // HTTP-only headers make no sense as gRPC metadata.
    metadata: prepared.headers.filter(([k]) => !/^(content-type|content-length|host|connection|te|user-agent)$/i.test(k)),
    ...(cfg.protoFiles?.length ? { protoFiles: cfg.protoFiles } : {}),
    ...(cfg.importPaths?.length ? { importPaths: cfg.importPaths } : {}),
    ...(!cfg.protoFiles?.length && cfg.protoSources?.length ? { protoSources: cfg.protoSources } : {}),
    ...(prepared.tls ? { tls: prepared.tls } : {}),
    verifySsl: prepared.verifySsl,
    timeoutMs: prepared.timeoutMs,
  };
}

/**
 * Call result → the response shape the rest of the app understands. `status` is the gRPC code
 * (0 = OK) so tests like "Status Code equals 0" work; the body is the message (unary / client
 * streaming) or a JSON array of messages (server / bidi streaming).
 */
export function grpcResponse(r: GrpcCallResult, cfg: GrpcConfig | undefined): HttpResponsePayload {
  const indent = (s: string) => s.split('\n').map((l) => `  ${l}`).join('\n');
  let body: string;
  if (r.code !== 0 && r.responses.length === 0) body = JSON.stringify({ error: { code: r.code, status: r.codeName, message: r.statusMessage } }, null, 2);
  else if (cfg?.serverStreaming) body = r.responses.length ? `[\n${r.responses.map(indent).join(',\n')}\n]` : '[]';
  else body = r.responses[0] ?? '{}';
  return {
    status: r.code,
    statusText: r.statusMessage ? `${r.codeName}: ${r.statusMessage}` : r.codeName,
    timeMs: r.timeMs,
    sizeBytes: new TextEncoder().encode(body).length,
    headers: r.metadata.map(([key, value]) => ({ key, value })),
    body,
    contentType: 'application/json',
    isBase64: false,
  };
}
