import type { TlsOptions } from '../../types/http';
import type { HttpRequestPayload, HttpResponsePayload, StreamEvent } from '../../types/http';
import type { Collection, Environment, HistoryEntry, SavedRequest } from '../../types/workspace';

export interface HttpAdapter {
  send(payload: HttpRequestPayload): Promise<HttpResponsePayload>;
  cancel(requestId: string): Promise<void>;
  /** Streams the response body (SSE, long polling…). Resolves when the stream ends; cancel() stops it. */
  stream(payload: HttpRequestPayload, onEvent: (e: StreamEvent) => void): Promise<void>;
}

/**
 * Persistence contract. Implemented by SQLite (desktop) and IndexedDB (web) with identical semantics:
 * - save* methods insert or update by id
 * - deleteCollection also deletes nested folders and their requests
 * - addHistory keeps only the newest `maxEntries` entries; listHistory returns newest first
 */
export interface StorageAdapter {
  listCollections(): Promise<Collection[]>;
  saveCollection(collection: Collection): Promise<void>;
  deleteCollection(id: string): Promise<void>;

  listRequests(): Promise<SavedRequest[]>;
  saveRequest(request: SavedRequest): Promise<void>;
  deleteRequest(id: string): Promise<void>;

  listHistory(limit?: number): Promise<HistoryEntry[]>;
  addHistory(entry: HistoryEntry, maxEntries?: number): Promise<void>;
  deleteHistory(id: string): Promise<void>;
  clearHistory(): Promise<void>;

  listEnvironments(): Promise<Environment[]>;
  saveEnvironment(environment: Environment): Promise<void>;
  deleteEnvironment(id: string): Promise<void>;

  getValue(key: string): Promise<string | null>;
  setValue(key: string, value: string): Promise<void>;
}

export interface PickedFile {
  name: string;
  contentType?: string;
  /** Desktop: absolute path (read by Rust when sending). */
  path?: string;
  /** Web: contents as base64. */
  dataBase64?: string;
}

export type SaveFormat = 'json' | 'xml' | 'html';

export const SAVE_FORMATS: Record<SaveFormat, { label: string; mime: string }> = {
  json: { label: 'JSON', mime: 'application/json' },
  xml: { label: 'XML', mime: 'application/xml' },
  html: { label: 'HTML', mime: 'text/html' },
};

/** "report" + "xml" → "report.xml" (an existing matching extension is kept). */
export function withExtension(name: string, format: SaveFormat): string {
  return new RegExp(`\\.${format}$`, 'i').test(name) ? name : `${name}.${format}`;
}

export interface FileAdapter {
  /** Opens a text file with one of the given extensions (without dots); null when cancelled. */
  openTextFile(extensions: string[]): Promise<string | null>;
  /** Saves text through a save dialog (desktop) or a download (web). False when the user cancels. */
  saveFile(defaultName: string, content: string, format: SaveFormat): Promise<boolean>;
  /** Any file, for form-data bodies. */
  pickFile(): Promise<PickedFile | null>;
  /** Desktop: absolute paths of several files (e.g. .proto); null when cancelled or unsupported. */
  pickPaths(extensions: string[]): Promise<string[] | null>;
  /** Several text files with their contents (both platforms); null when cancelled. */
  openTextFiles(extensions: string[]): Promise<Array<{ name: string; content: string }> | null>;
}

const MIME: Record<string, string> = {
  json: 'application/json', txt: 'text/plain', csv: 'text/csv', xml: 'application/xml', html: 'text/html',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  pdf: 'application/pdf', zip: 'application/zip', mp4: 'video/mp4', mp3: 'audio/mpeg',
};

export function guessContentType(fileName: string): string | undefined {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  return MIME[ext];
}

export class StorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageError';
  }
}

/** OAuth 2.0 authorization code sign-in (desktop: system browser + loopback; web: popup). */
export interface OAuthAdapter {
  /**
   * Opens the provider's sign-in page built by `buildUrl(redirectUri)` and resolves with the full
   * callback URL (with `code`/`state` or `error`).
   */
  authorize(buildUrl: (redirectUri: string) => string, signal?: AbortSignal): Promise<string>;
}

/** A request received by the desktop mock server. */
export interface MockServerRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
}

export interface MockServerReply {
  status: number;
  headers: Array<{ key: string; value: string }>;
  body: string;
}

/** Local mock server (desktop only; the web build points to the CLI instead). */
export interface MockServerAdapter {
  readonly supported: boolean;
  /** Listens on 127.0.0.1:`port` (0 = any free port); returns the bound port. */
  start(port: number, handle: (req: MockServerRequest) => MockServerReply): Promise<number>;
  stop(): Promise<void>;
  status(): Promise<number | null>;
}


/** Workspace folders (desktop): a collection kept as JSON files in a folder the user picked. */
export interface WorkspaceFolderAdapter {
  readonly supported: boolean;
  /** Native folder picker; null when cancelled. Only picked folders can be read or written. */
  pickFolder(): Promise<string | null>;
  read(root: string): Promise<Array<{ path: string; content: string }>>;
  write(root: string, write: Array<{ path: string; content: string }>, remove: string[]): Promise<void>;
  /** Calls `onChange` (debounced) when files in the folder change; returns a stop function. */
  watch(root: string, onChange: () => void): Promise<() => void>;
  unlink(root: string): Promise<void>;
}

export interface GrpcMethodInfo {
  name: string;
  inputType: string;
  outputType: string;
  clientStreaming: boolean;
  serverStreaming: boolean;
  /** JSON skeleton of the input message. */
  template: string;
}

export interface GrpcServiceInfo {
  name: string;
  methods: GrpcMethodInfo[];
}

export interface GrpcTarget {
  url: string;
  protoFiles?: string[];
  protoSources?: Array<{ name: string; content: string }>;
  importPaths?: string[];
  tls?: TlsOptions;
  verifySsl?: boolean;
  timeoutMs?: number;
}

export interface GrpcCallPayload extends GrpcTarget {
  requestId: string;
  service: string;
  method: string;
  /** JSON messages (several only for client/bidi streaming). */
  messages: string[];
  metadata: Array<[string, string]>;
}

export interface GrpcCallResult {
  code: number;
  codeName: string;
  statusMessage: string;
  metadata: Array<[string, string]>;
  responses: string[];
  timeMs: number;
}

export type GrpcStreamEvent = { kind: 'opened' } | { kind: 'headers'; metadata: Array<[string, string]> } | { kind: 'message'; json: string } | { kind: 'end'; result: GrpcCallResult };

/** gRPC client: tonic in the desktop app, @grpc/grpc-js behind the web proxy and in the CLI. */
export interface GrpcAdapter {
  readonly supported: boolean;
  describe(target: GrpcTarget): Promise<GrpcServiceInfo[]>;
  invoke(call: GrpcCallPayload, onMessage?: (json: string) => void): Promise<GrpcCallResult>;
  cancel(requestId: string): Promise<void>;
  /** Interactive client/bidi stream; resolves when the call has finished (after the `end` event). */
  openStream(call: GrpcCallPayload, onEvent: (e: GrpcStreamEvent) => void): Promise<void>;
  streamSend(requestId: string, json: string): Promise<void>;
  /** Half-close the request side. */
  streamEnd(requestId: string): Promise<void>;
}
