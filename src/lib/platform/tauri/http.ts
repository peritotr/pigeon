import { Channel, invoke } from '@tauri-apps/api/core';
import type { HttpAdapter } from '../types';
import { HttpAdapterError, type HttpErrorCode, type HttpErrorKind, type HttpResponsePayload, type StreamEvent } from '../../../types/http';

interface RustError {
  kind: HttpErrorKind;
  code?: HttpErrorCode;
  message: string;
}

function toAdapterError(e: unknown): HttpAdapterError {
  if (e && typeof e === 'object' && 'kind' in e && 'message' in e) {
    const re = e as RustError;
    return new HttpAdapterError(re.message, re.kind, re.code);
  }
  return new HttpAdapterError(String(e), 'internal');
}

export const tauriHttpAdapter: HttpAdapter = {
  async send(payload) {
    try {
      return await invoke<HttpResponsePayload>('send_http_request', { payload });
    } catch (e) {
      throw toAdapterError(e);
    }
  },
  async stream(payload, onEvent) {
    const channel = new Channel<StreamEvent>();
    channel.onmessage = onEvent;
    try {
      await invoke('stream_http_request', { payload, onEvent: channel });
    } catch (e) {
      throw toAdapterError(e);
    }
  },
  async cancel(requestId) {
    try {
      await invoke('cancel_http_request', { requestId });
    } catch (e) {
      throw toAdapterError(e);
    }
  },
};
