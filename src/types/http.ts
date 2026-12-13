export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export interface KeyValueRow {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
}

export type BodyMode = 'none' | 'json' | 'text' | 'urlencoded' | 'form' | 'graphql';

/** One multipart/form-data part as sent to an adapter. */
export interface MultipartPart {
  name: string;
  /** Text field value. */
  value?: string;
  /** File parts: name shown to the server. */
  fileName?: string;
  contentType?: string;
  /** File contents (web), base64. */
  dataBase64?: string;
  /** File path on disk (desktop). */
  filePath?: string;
}

export interface HttpRequestPayload {
  requestId: string;
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  body: string | null;
  /** When set, the request is sent as multipart/form-data and `body` is ignored. */
  multipart?: MultipartPart[];
  timeoutMs?: number;
  verifySsl?: boolean;
  followRedirects?: boolean;
  /** Desktop: extra CA roots and a client certificate (paths to PEM files). */
  tls?: TlsOptions;
}

export interface TlsOptions {
  caFiles: string[];
  clientCert?: { certFile: string; keyFile: string };
}

export interface HttpResponsePayload {
  status: number;
  statusText: string;
  timeMs: number;
  sizeBytes: number;
  headers: Array<{ key: string; value: string }>;
  body: string;
  contentType: string;
  isBase64: boolean;
}

export type HttpErrorKind = 'cancelled' | 'timeout' | 'network' | 'invalid_request' | 'internal';

/**
 * Machine-readable failure code shared by the Rust engine, the web proxy and the web adapter.
 * Drives the response panel's error states.
 */
export type HttpErrorCode =
  | 'ECONNREFUSED'
  | 'ENOTFOUND'
  | 'TIMEOUT'
  | 'SELF_SIGNED_CERT'
  | 'CERT_INVALID'
  | 'PROXY_UNREACHABLE'
  | 'PROXY_UNAUTHORIZED'
  | 'BLOCKED_ADDRESS'
  | 'NETWORK_ERROR'
  | 'INVALID_REQUEST'
  | 'CANCELLED'
  | 'INTERNAL';

/** Normalised error thrown by every HttpAdapter. */
export class HttpAdapterError extends Error {
  constructor(
    message: string,
    public readonly kind: HttpErrorKind,
    public readonly code: HttpErrorCode = defaultCode(kind),
  ) {
    super(message);
    this.name = 'HttpAdapterError';
  }
}

function defaultCode(kind: HttpErrorKind): HttpErrorCode {
  switch (kind) {
    case 'cancelled':
      return 'CANCELLED';
    case 'timeout':
      return 'TIMEOUT';
    case 'invalid_request':
      return 'INVALID_REQUEST';
    case 'internal':
      return 'INTERNAL';
    default:
      return 'NETWORK_ERROR';
  }
}

/** Streaming response events (desktop: Tauri channel, web: proxy NDJSON). */
export type StreamEvent =
  | { type: 'head'; status: number; statusText: string; headers: Array<{ key: string; value: string }>; contentType: string }
  | { type: 'chunk'; text: string }
  | { type: 'end'; timeMs: number; sizeBytes: number };
