import type { Assertion, Capture } from './assertions';
import type { BodyMode, HttpMethod, HttpResponsePayload, KeyValueRow } from './http';

/** Row of a form-data / x-www-form-urlencoded body. */
export interface FormField {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
  type: 'text' | 'file';
  fileName?: string;
  contentType?: string;
  /** Desktop: absolute path read when sending. */
  filePath?: string;
  /** Web: file contents, base64 (kept with the request). */
  fileData?: string;
}

/** 'inherit' uses the nearest collection/folder auth. */
export interface GraphqlBody {
  query: string;
  /** JSON object text (may contain {{variables}}). */
  variables: string;
  operationName?: string;
}

export type AuthType = 'inherit' | 'none' | 'bearer' | 'basic' | 'digest' | 'apikey' | 'oauth2' | 'awsv4';

/** AWS Signature v4: requests are signed when sent. */
export interface AwsAuthConfig {
  accessKey: string;
  secretKey: string;
  sessionToken: string;
  region: string;
  service: string;
}

export type OAuth2Grant = 'authorization_code' | 'client_credentials';

/** OAuth 2.0 settings (all fields may contain {{variables}}). */
export interface OAuth2Config {
  grantType: OAuth2Grant;
  authUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  audience: string;
  usePkce: boolean;
  /** How client credentials are sent to the token endpoint. */
  clientAuth: 'header' | 'body';
}

export interface OAuth2Token {
  accessToken: string;
  tokenType: string;
  /** Epoch ms; undefined when the server gave no expiry. */
  expiresAt?: number;
  refreshToken?: string;
  scope?: string;
  obtainedAt: number;
}

/** All auth fields live side by side so switching type doesn't lose what was typed. */
export interface AuthConfig {
  type: AuthType;
  token: string;
  username: string;
  password: string;
  apiKeyName: string;
  apiKeyValue: string;
  apiKeyIn: 'header' | 'query';
  oauth2?: OAuth2Config;
  aws?: AwsAuthConfig;
}

/** http: regular request; sse: streamed Server-Sent Events; ws: WebSocket session; grpc: gRPC call. */
export type RequestProtocol = 'http' | 'sse' | 'ws' | 'grpc';

/** gRPC target method. The message is the request body (JSON); metadata are the headers. */
export interface GrpcConfig {
  /** Fully-qualified service, e.g. `shop.v1.Orders`. */
  service: string;
  method: string;
  /** .proto files (desktop paths); empty = server reflection. */
  protoFiles?: string[];
  importPaths?: string[];
  /** .proto files by content (browser upload, gRPC-Web); used when there are no paths. */
  protoSources?: Array<{ name: string; content: string }>;
  /** `grpc-web`: gRPC-Web text mode over HTTP/1.1 (Envoy, grpcwebproxy …). Default: native gRPC. */
  transport?: 'grpc-web';
  /** Call type of the method, remembered when it is picked (client streaming takes a JSON array). */
  clientStreaming?: boolean;
  serverStreaming?: boolean;
}

/** A saved example response: what the mock server returns for the request. */
export interface ResponseExample {
  id: string;
  name: string;
  status: number;
  headers: Array<{ key: string; value: string }>;
  body: string;
}

/** Everything needed to rebuild a request in the editor. Stored as JSON on both platforms. */
export interface RequestDefinition {
  protocol?: RequestProtocol;
  method: HttpMethod;
  url: string;
  params: KeyValueRow[];
  headers: KeyValueRow[];
  bodyMode: BodyMode;
  body: string;
  /** Fields for the `form` (multipart) and `urlencoded` body modes. */
  formFields?: FormField[];
  /** `graphql` body mode: sent as {query, variables, operationName}. */
  graphql?: GraphqlBody;
  auth: AuthConfig;
  /** Declarative response tests (Tests tab). */
  tests: Assertion[];
  /** Values copied from the response into environment variables. */
  captures?: Capture[];
  /** JavaScript run in the sandbox right before sending (Postman `pm` subset). */
  preRequestScript?: string;
  /** Set for `protocol: 'grpc'`. */
  grpc?: GrpcConfig;
  /** Per-request override ("Disable SSL Verification for This Request"); undefined = use settings. */
  verifySsl?: boolean;
  /** Example responses (served by the mock server; not part of the dirty check). */
  examples?: ResponseExample[];
}

export interface EnvVariable {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
  isSecret: boolean;
}

export const GLOBAL_ENV_ID = 'global';

/** `id === GLOBAL_ENV_ID` is the always-applied Global environment. */
export interface Environment {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  variables: EnvVariable[];
  createdAt: number;
  updatedAt: number;
}

/** Client certificate (mutual TLS) used for HTTPS requests to matching hosts (desktop). */
export interface ClientCertificate {
  id: string;
  /** "api.example.com", "api.example.com:8443" or "*.example.com". */
  host: string;
  /** PEM certificate file (may also contain the key). */
  certFile: string;
  /** PEM private key file (unencrypted); same as certFile when combined. */
  keyFile: string;
  enabled: boolean;
}

export interface CertificateSettings {
  /** PEM files with extra trusted CA certificates (added to the system roots). */
  caFiles: string[];
  clients: ClientCertificate[];
}

export interface AppSettings {
  timeoutMs: number;
  followRedirects: boolean;
  verifySsl: boolean;
  /** Store Set-Cookie values and send them with later requests to the same site. */
  useCookieJar: boolean;
  /** Web mode only: proxy endpoint (absolute URL or path). */
  proxyUrl: string;
  /** Web mode only: sent as X-Proxy-Token when the proxy requires one. */
  proxyToken: string;
  theme: ThemePreference;
  /** Desktop only: custom CAs and client certificates. */
  certificates: CertificateSettings;
}

export type ThemePreference = 'dark' | 'light' | 'system';

export const DEFAULT_SETTINGS: AppSettings = {
  timeoutMs: 30_000,
  followRedirects: true,
  verifySsl: true,
  useCookieJar: true,
  proxyUrl: '/api/proxy',
  proxyToken: '',
  theme: 'dark',
  certificates: { caFiles: [], clients: [] },
};

/** Top-level collection when `parentId` is null, otherwise a folder inside one. */
export interface Collection {
  id: string;
  parentId: string | null;
  name: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  /** Auth inherited by requests set to "Inherit from parent". Absent / 'inherit' defers to the parent. */
  auth?: AuthConfig;
}

export interface SavedRequest {
  id: string;
  collectionId: string;
  name: string;
  sortOrder: number;
  request: RequestDefinition;
  createdAt: number;
  updatedAt: number;
}

/** Response kept with a history entry; large bodies are cut to STORED_BODY_LIMIT. */
export interface StoredResponse extends HttpResponsePayload {
  truncated: boolean;
}

export const STORED_BODY_LIMIT = 256 * 1024;

export interface HistoryEntry {
  id: string;
  request: RequestDefinition;
  status: number | null;
  timeMs: number | null;
  sizeBytes: number | null;
  error: string | null;
  createdAt: number;
  response?: StoredResponse;
}

/** Persisted part of a tab (responses are not persisted). */
export interface PersistedTab {
  id: string;
  savedRequestId: string | null;
  name: string;
  request: RequestDefinition;
  /** Normalised snapshot of the last saved/opened state, used for the dirty indicator. */
  baseline: string;
}

export interface SessionState {
  version: 1;
  tabs: PersistedTab[];
  activeTabId: string | null;
  sidebar: { view: 'collections' | 'history'; expandedIds: string[]; open?: boolean };
  layout?: { splitDirection: 'row' | 'column' };
}

export const HISTORY_LIMIT = 200;
