import { grpcPayload } from '../lib/grpcModel';
import { invokeGrpcWeb } from '../lib/grpcWeb';
import { grpc, grpcWebCodec } from '../lib/platform';
import type { GrpcCallResult } from '../lib/platform/types';
import type { PreparedRequest } from '../lib/requestBuilder';
import type { GrpcConfig } from '../types/workspace';
import { sendPrepared } from './httpSend';

/** One gRPC call: native gRPC through the platform adapter, or gRPC-Web over the normal HTTP path. */
export function callGrpc(requestId: string, prepared: PreparedRequest, cfg: GrpcConfig | undefined): Promise<GrpcCallResult> {
  const c = cfg ?? { service: '', method: '' };
  if (c.transport === 'grpc-web') return invokeGrpcWeb(prepared, c, grpcWebCodec, (p) => sendPrepared(requestId, p));
  return grpc.invoke(grpcPayload(requestId, prepared, c));
}
