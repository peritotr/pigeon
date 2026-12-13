import { invoke } from '@tauri-apps/api/core';
import { fromBase64, toBase64 } from '../../hash';
import type { GrpcWebCodec } from '../../grpcWeb';
import type { GrpcConfig } from '../../../types/workspace';
import type { GrpcServiceInfo } from '../types';

const msg = (e: unknown) => new Error(e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e));
const args = (cfg: GrpcConfig) => ({ service: cfg.service, method: cfg.method, protoFiles: cfg.protoFiles ?? [], importPaths: cfg.importPaths ?? [], protoSources: cfg.protoSources ?? [] });

/** Desktop: protobuf encoding in Rust (prost-reflect); the webview's CSP rightly forbids protobufjs' generated code. */
export const tauriGrpcWebCodec: GrpcWebCodec = {
  async describe(cfg) {
    try {
      return await invoke<GrpcServiceInfo[]>('grpc_describe', { args: { url: '', protoFiles: cfg.protoFiles ?? [], importPaths: cfg.importPaths ?? [], protoSources: cfg.protoSources ?? [] } });
    } catch (e) {
      throw msg(e);
    }
  },
  async encode(cfg, json) {
    try {
      const [path, b64] = await invoke<[string, string]>('grpc_codec_encode', { args: args(cfg), message: json });
      return { path, bytes: fromBase64(b64) };
    } catch (e) {
      throw msg(e);
    }
  },
  async decode(cfg, payloads) {
    try {
      return await invoke<string[]>('grpc_codec_decode', { args: args(cfg), messages: payloads.map(toBase64) });
    } catch (e) {
      throw msg(e);
    }
  },
};
