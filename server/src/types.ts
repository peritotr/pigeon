// Mirrors src/types/http.ts in the frontend. Kept separate so the server builds on its own.
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export interface MultipartPart {
  name: string;
  value?: string;
  fileName?: string;
  contentType?: string;
  dataBase64?: string;
  filePath?: string;
}

export interface HttpRequestPayload {
  requestId: string;
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  body: string | null;
  multipart?: MultipartPart[];
  timeoutMs?: number;
  verifySsl?: boolean;
  followRedirects?: boolean;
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

export type ErrorKind = 'cancelled' | 'timeout' | 'network' | 'invalid_request' | 'internal';

/** Mirrors HttpErrorCode in src/types/http.ts. */
export type ErrorCode =
  | 'ECONNREFUSED'
  | 'ENOTFOUND'
  | 'TIMEOUT'
  | 'SELF_SIGNED_CERT'
  | 'CERT_INVALID'
  | 'NETWORK_ERROR'
  | 'BLOCKED_ADDRESS'
  | 'PROXY_UNAUTHORIZED'
  | 'INVALID_REQUEST'
  | 'CANCELLED'
  | 'INTERNAL';

export interface ErrorPayload {
  kind: ErrorKind;
  code: ErrorCode;
  message: string;
}
