import type { HttpMethod } from '../../types/http';

export const METHOD_TEXT: Record<HttpMethod, string> = {
  GET: 'text-method-get',
  POST: 'text-method-post',
  PUT: 'text-method-put',
  PATCH: 'text-method-patch',
  DELETE: 'text-method-delete',
  HEAD: 'text-method-head',
  OPTIONS: 'text-method-options',
};

import type { RequestDefinition } from '../../types/workspace';

/** Method label for a request, or WS / SSE for streaming protocols. */
export function requestTag(r: Pick<RequestDefinition, 'protocol' | 'method'>): { label: string; cls: string } {
  if (r.protocol === 'ws') return { label: 'WS', cls: 'text-proto-ws' };
  if (r.protocol === 'sse') return { label: 'SSE', cls: 'text-proto-sse' };
  if (r.protocol === 'grpc') return { label: 'gRPC', cls: 'text-proto-grpc' };
  return { label: shortMethod(r.method), cls: METHOD_TEXT[r.method] };
}

/** Label used in tabs, tree and history (design: DELETE → DEL). */
export function shortMethod(m: HttpMethod): string {
  return m === 'DELETE' ? 'DEL' : m === 'OPTIONS' ? 'OPT' : m;
}

export type Tone = 'success' | 'info' | 'warning' | 'danger' | 'neutral';

export const TONE_BADGE: Record<Tone, string> = {
  success: 'bg-success-bg text-success',
  info: 'bg-accent/15 text-variable',
  warning: 'bg-warning-bg text-warning',
  danger: 'bg-danger-bg text-danger',
  neutral: 'bg-elevated text-secondary',
};

export const TONE_TEXT: Record<Tone, string> = {
  success: 'text-success',
  info: 'text-variable',
  warning: 'text-warning',
  danger: 'text-danger',
  neutral: 'text-secondary',
};

export function statusTone(status: number): Tone {
  if (status >= 500) return 'danger';
  if (status >= 400) return 'warning';
  if (status >= 300) return 'info';
  if (status >= 200) return 'success';
  return 'neutral';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function formatMs(ms: number): string {
  return `${Math.round(ms).toLocaleString('en-US')} ms`;
}
