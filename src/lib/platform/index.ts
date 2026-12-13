import type { FileAdapter, HttpAdapter, MockServerAdapter, OAuthAdapter, GrpcAdapter, StorageAdapter, WorkspaceFolderAdapter } from './types';
import { tauriGrpcAdapter } from './tauri/grpc';
import { tauriGrpcWebCodec } from './tauri/grpcWebCodec';
import { protobufjsCodec, type GrpcWebCodec } from '../grpcWeb';
import { webGrpcAdapter } from './web/grpc';
import { tauriWorkspaceFolderAdapter } from './tauri/workspaceFolder';
import { webWorkspaceFolderAdapter } from './web/workspaceFolder';
import { tauriMockAdapter } from './tauri/mock';
import { webMockAdapter } from './web/mock';
import { tauriOAuthAdapter } from './tauri/oauth';
import { webOAuthAdapter } from './web/oauth';
import { tauriFileAdapter } from './tauri/file';
import { webFileAdapter } from './web/file';
import { tauriUpdates, type UpdateInfo } from './updates';
import { tauriHttpAdapter } from './tauri/http';
import { tauriStorageAdapter } from './tauri/storage';
import { getProxyEndpoint, setProxyEndpoint, setProxyToken, webHttpAdapter } from './web/http';
import { createWebStorage } from './web/storage';

export type { HttpAdapter, StorageAdapter, FileAdapter, OAuthAdapter, MockServerAdapter } from './types';
export { StorageError } from './types';

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const platformName: 'desktop' | 'web' = isTauri() ? 'desktop' : 'web';

export const http: HttpAdapter = isTauri() ? tauriHttpAdapter : webHttpAdapter;

/** Runtime HTTP configuration (web: which proxy endpoint to use). No-op on desktop. */
export function configureHttp(opts: { proxyUrl: string; proxyToken?: string }): void {
  if (isTauri()) return;
  setProxyEndpoint(opts.proxyUrl);
  setProxyToken(opts.proxyToken ?? '');
}

export { getProxyEndpoint };

export const storage: StorageAdapter = isTauri() ? tauriStorageAdapter : createWebStorage();

export const files: FileAdapter = isTauri() ? tauriFileAdapter : webFileAdapter;

export const oauth: OAuthAdapter = isTauri() ? tauriOAuthAdapter : webOAuthAdapter;

export const mockServer: MockServerAdapter = isTauri() ? tauriMockAdapter : webMockAdapter;

export const grpc: GrpcAdapter = isTauri() ? tauriGrpcAdapter : webGrpcAdapter;

/** Protobuf codec for gRPC-Web calls (Rust on desktop, protobufjs in the browser). */
export const grpcWebCodec: GrpcWebCodec = isTauri() ? tauriGrpcWebCodec : protobufjsCodec();

export const workspaceFolders: WorkspaceFolderAdapter = isTauri() ? tauriWorkspaceFolderAdapter : webWorkspaceFolderAdapter;

export type { UpdateInfo };

/** Desktop updates; null in the browser (the web build is updated by redeploying). */
export const updates = isTauri() ? tauriUpdates : null;

/**
 * Where secret environment values are kept: the OS credential store's name on desktop, or null
 * (desktop without a credential store, or the browser, where they stay in IndexedDB).
 */
export async function secretStorageLabel(): Promise<string | null> {
  if (!isTauri()) return null;
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<string | null>('secret_storage_status');
  } catch {
    return null;
  }
}

