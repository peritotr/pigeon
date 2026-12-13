import { create } from 'zustand';
import { tlsFor } from '../lib/certificates';
import { grpc, grpcWebCodec } from '../lib/platform';
import type { GrpcServiceInfo } from '../lib/platform/types';
import { resolveString } from '../lib/variableResolver';
import type { GrpcConfig } from '../types/workspace';
import { currentScope } from './useEnvStore';
import { useSettingsStore } from './useSettingsStore';

export interface SchemaEntry {
  services: GrpcServiceInfo[];
  loading: boolean;
  error: string | null;
  source: 'reflection' | 'proto';
}

/** Services per schema source (server address for reflection, file list for .proto). */
export const schemaKey = (url: string, cfg: GrpcConfig | undefined) =>
  cfg?.protoFiles?.length && cfg.transport !== 'grpc-web'
    ? `proto:${cfg.protoFiles.join('|')}`
    : cfg?.protoSources?.length
      ? `sources:${cfg.protoSources.map((s) => `${s.name}:${s.content.length}`).join('|')}`
      : `${cfg?.transport === 'grpc-web' ? 'web' : 'reflection'}:${url.trim()}`;

interface SchemaState {
  entries: Record<string, SchemaEntry>;
  load(url: string, cfg: GrpcConfig | undefined): Promise<GrpcServiceInfo[] | null>;
}

export const useGrpcSchemaStore = create<SchemaState>((set) => ({
  entries: {},
  async load(url, cfg) {
    const resolvedUrl = resolveString(url, currentScope()).trim();
    const key = schemaKey(url, cfg);
    const source = cfg?.protoFiles?.length || cfg?.protoSources?.length ? 'proto' : 'reflection';
    set((s) => ({ entries: { ...s.entries, [key]: { services: s.entries[key]?.services ?? [], loading: true, error: null, source } } }));
    try {
      const settings = useSettingsStore.getState().settings;
      const target = resolvedUrl.includes('://') ? resolvedUrl : `grpc://${resolvedUrl}`;
      if (cfg?.transport === 'grpc-web') {
        // No reflection in gRPC-Web: the schema is the uploaded .proto sources.
        if (!cfg.protoSources?.length && !cfg.protoFiles?.length) throw new Error('gRPC-Web needs the .proto files of the service (Import .proto…)');
        const services = await grpcWebCodec.describe(cfg);
        set((s) => ({ entries: { ...s.entries, [key]: { services, loading: false, error: null, source } } }));
        return services;
      }
      const services = await grpc.describe({
        url: target,
        ...(cfg?.protoFiles?.length ? { protoFiles: cfg.protoFiles, importPaths: cfg.importPaths ?? [] } : cfg?.protoSources?.length ? { protoSources: cfg.protoSources } : {}),
        tls: tlsFor(target.replace(/^grpcs:/, 'https:').replace(/^grpc:/, 'http:'), settings.certificates),
        verifySsl: settings.verifySsl,
        timeoutMs: Math.min(settings.timeoutMs, 30_000),
      });
      set((s) => ({ entries: { ...s.entries, [key]: { services, loading: false, error: null, source } } }));
      return services;
    } catch (e) {
      set((s) => ({ entries: { ...s.entries, [key]: { services: [], loading: false, error: e instanceof Error ? e.message : String(e), source } } }));
      return null;
    }
  },
}));
