import { Channel, invoke } from '@tauri-apps/api/core';
import { HttpAdapterError, type HttpErrorCode, type HttpErrorKind } from '../../../types/http';
import type { GrpcAdapter, GrpcCallResult, GrpcServiceInfo, GrpcStreamEvent } from '../types';

interface RustError {
  kind?: string;
  code?: string;
  message?: string;
}

function toError(e: unknown): Error {
  const r = (e && typeof e === 'object' ? e : {}) as RustError;
  const message = r.message ?? String(e);
  const kind: HttpErrorKind = r.kind === 'cancelled' || r.kind === 'timeout' || r.kind === 'network' || r.kind === 'invalid_request' ? r.kind : 'internal';
  return new HttpAdapterError(message, kind, (r.code as HttpErrorCode | undefined) || undefined);
}

/** tonic + prost-reflect in Rust (src-tauri/src/grpc.rs). */
export const tauriGrpcAdapter: GrpcAdapter = {
  supported: true,
  async describe(target) {
    try {
      return await invoke<GrpcServiceInfo[]>('grpc_describe', { args: target });
    } catch (e) {
      throw toError(e);
    }
  },
  async invoke(call, onMessage) {
    const channel = new Channel<string>();
    if (onMessage) channel.onmessage = onMessage;
    try {
      return await invoke<GrpcCallResult>('grpc_invoke', { call, onMessage: channel });
    } catch (e) {
      throw toError(e);
    }
  },
  async cancel(requestId) {
    await invoke('cancel_http_request', { requestId }).catch(() => undefined);
  },
  async openStream(call, onEvent) {
    const channel = new Channel<GrpcStreamEvent>();
    channel.onmessage = onEvent;
    try {
      await invoke('grpc_stream_open', { call, onEvent: channel });
    } catch (e) {
      throw toError(e);
    }
  },
  async streamSend(requestId, message) {
    try {
      await invoke('grpc_stream_send', { requestId, message });
    } catch (e) {
      throw toError(e);
    }
  },
  async streamEnd(requestId) {
    await invoke('grpc_stream_end', { requestId }).catch(() => undefined);
  },
};
