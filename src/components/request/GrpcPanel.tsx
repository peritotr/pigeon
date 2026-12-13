import { FileCode2, Radio, RefreshCw, Send, X } from 'lucide-react';
import { openGrpcStreamTab, sendGrpcStreamMessage } from '../../store/workspace';
import { useEffect, useMemo } from 'react';
import { files, platformName } from '../../lib/platform';
import type { GrpcMethodInfo } from '../../lib/platform/types';
import { schemaKey, useGrpcSchemaStore } from '../../store/useGrpcSchemaStore';
import { useActiveTab, useTabStore } from '../../store/useTabStore';
import { useVariableScope } from '../../store/useEnvStore';
import { useUiStore } from '../../store/useUiStore';
import type { GrpcConfig } from '../../types/workspace';
import { CodeEditor } from '../common/CodeEditor';
import { inputClass } from '../common/ui';

const kindLabel = (m: Pick<GrpcMethodInfo, 'clientStreaming' | 'serverStreaming'>) =>
  m.clientStreaming && m.serverStreaming ? 'bidi streaming' : m.clientStreaming ? 'client streaming' : m.serverStreaming ? 'server streaming' : 'unary';

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** Template for the message editor: client streaming takes an array of messages. */
function templateFor(m: GrpcMethodInfo): string {
  if (!m.clientStreaming) return m.template;
  return `[\n${m.template.split('\n').map((l) => `  ${l}`).join('\n')}\n]`;
}

/** Interactive streaming: open the call, send the editor's message one at a time, half-close. */
function StreamControls({ tabId }: { tabId: string }) {
  const stream = useTabStore((s) => s.tabs.find((t) => t.id === tabId)?.stream);
  const cancel = useTabStore((s) => s.cancel);
  const grpcStreamEnd = useTabStore((s) => s.grpcStreamEnd);
  const active = stream?.protocol === 'grpc' && (stream.state === 'open' || stream.state === 'connecting');
  const btn = 'flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-[12px] font-medium text-secondary hover:border-border-hover hover:text-fg disabled:opacity-50';
  return (
    <div className="flex min-h-[36px] shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-1">
      <span className="text-[11px] text-muted">Interactive stream</span>
      {!active ? (
        <button type="button" className={btn} onClick={() => void openGrpcStreamTab(tabId)}>
          <Radio size={12} /> Open Stream
        </button>
      ) : (
        <>
          <button
            type="button"
            disabled={stream?.state !== 'open'}
            onClick={() => sendGrpcStreamMessage(tabId)}
            className="flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            <Send size={12} /> Send Message
          </button>
          <button type="button" className={btn} disabled={stream?.state !== 'open'} onClick={() => void grpcStreamEnd(tabId)}>
            End Stream
          </button>
          <button type="button" className={btn} onClick={() => void cancel(tabId)}>
            <X size={12} /> Cancel
          </button>
          <span className="font-mono text-[11px] text-muted">{stream?.state === 'connecting' ? 'connecting…' : `${stream?.items.filter((i) => i.kind === 'out').length ?? 0} sent · ${stream?.items.filter((i) => i.kind === 'in').length ?? 0} received`}</span>
        </>
      )}
    </div>
  );
}

/** gRPC Message tab: schema source, service/method picker and the JSON message. */
export function GrpcPanel() {
  const tab = useActiveTab();
  const setGrpc = useTabStore((s) => s.setGrpc);
  const setBody = useTabStore((s) => s.setBody);
  const cfg: GrpcConfig = tab.request.grpc ?? { service: '', method: '' };
  const key = schemaKey(tab.request.url, cfg);
  const entry = useGrpcSchemaStore((s) => s.entries[key]);
  const load = useGrpcSchemaStore((s) => s.load);
  const scope = useVariableScope();
  const services = entry?.services ?? [];
  const service = services.find((s) => s.name === cfg.service);
  const method = service?.methods.find((m) => m.name === cfg.method);
  const desktop = platformName === 'desktop';
  const streamOpen = tab.stream?.protocol === 'grpc' && tab.stream.state === 'open';

  const pickMethod = (serviceName: string, methodName: string) => {
    const svc = services.find((s) => s.name === serviceName);
    const m = svc?.methods.find((x) => x.name === methodName) ?? svc?.methods[0];
    const next: GrpcConfig = {
      ...cfg,
      service: serviceName,
      method: m?.name ?? '',
      ...(m?.clientStreaming ? { clientStreaming: true } : { clientStreaming: undefined }),
      ...(m?.serverStreaming ? { serverStreaming: true } : { serverStreaming: undefined }),
    };
    setGrpc(tab.id, JSON.parse(JSON.stringify(next)) as GrpcConfig);
    // A fresh skeleton when the editor is empty or still holds the previous template.
    const body = tab.request.body.trim();
    const prev = method ? templateFor(method).trim() : '';
    if (m && (!body || body === '{}' || body === prev)) setBody(tab.id, templateFor(m));
  };

  const web = cfg.transport === 'grpc-web';
  const importProtos = async () => {
    let next: GrpcConfig;
    if (desktop && !web) {
      // Desktop + native gRPC: keep paths (imports are resolved next to the files).
      const paths = await files.pickPaths(['proto']);
      if (!paths?.length) return;
      next = { ...cfg, protoFiles: paths };
      delete next.protoSources;
    } else {
      // Browser, or gRPC-Web: the contents travel with the request.
      let picked: Array<{ name: string; content: string }> | null;
      try {
        picked = await files.openTextFiles(['proto']);
      } catch (e) {
        return useUiStore.getState().toast(e instanceof Error ? e.message : String(e));
      }
      if (!picked?.length) return;
      next = { ...cfg, protoSources: picked };
      delete next.protoFiles;
      delete next.importPaths;
    }
    setGrpc(tab.id, next);
    const loaded = await load(tab.request.url, next);
    if (loaded?.[0] && !loaded.some((s) => s.name === cfg.service)) {
      setGrpc(tab.id, { ...next, service: loaded[0].name, method: loaded[0].methods[0]?.name ?? '' });
    }
  };

  const useReflection = async () => {
    const next: GrpcConfig = { ...cfg };
    delete next.protoFiles;
    delete next.importPaths;
    delete next.protoSources;
    setGrpc(tab.id, next);
    if (!tab.request.url.trim()) return useUiStore.getState().toast('Enter the server address first, e.g. grpc://localhost:50051');
    await load(tab.request.url, next);
  };

  const options = useMemo(() => services.map((s) => s.name), [services]);

  // A schema saved with the request (.proto paths or contents) loads by itself; reflection waits for Load Services.
  const hasSavedSchema = !!(cfg.protoFiles?.length || cfg.protoSources?.length);
  useEffect(() => {
    if (hasSavedSchema && !entry) void load(tab.request.url, cfg);
    // Only when the schema source changes (key), not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, hasSavedSchema]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[38px] shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1.5">
        <button
          type="button"
          onClick={() => void useReflection()}
          disabled={entry?.loading || web}
          title={web ? 'gRPC-Web has no reflection: import the .proto files' : 'Ask the server for its services (gRPC server reflection)'}
          className="flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-[12px] font-medium text-secondary hover:border-border-hover hover:text-fg disabled:opacity-50"
        >
          <RefreshCw size={12} className={entry?.loading ? 'animate-spin' : ''} /> {cfg.protoFiles?.length || cfg.protoSources?.length ? 'Use Reflection' : 'Load Services'}
        </button>
        <button
          type="button"
          onClick={() => void importProtos()}
          title="Use .proto files instead of reflection"
          className="flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-[12px] font-medium text-secondary hover:border-border-hover hover:text-fg disabled:opacity-50"
        >
          <FileCode2 size={12} /> Import .proto…
        </button>
        <select
          aria-label="Transport"
          value={web ? 'grpc-web' : 'grpc'}
          onChange={(e) => {
            const next: GrpcConfig = { ...cfg };
            if (e.target.value === 'grpc-web') next.transport = 'grpc-web';
            else delete next.transport;
            setGrpc(tab.id, next);
          }}
          title="gRPC-Web: for servers behind Envoy / grpcwebproxy (HTTP/1.1, unary and server streaming)"
          className={`${inputClass} h-7 w-[104px]`}
        >
          <option value="grpc">gRPC</option>
          <option value="grpc-web">gRPC-Web</option>
        </select>
        <label className="sr-only" htmlFor="grpc-service">
          Service
        </label>
        <select
          id="grpc-service"
          aria-label="Service"
          value={service ? cfg.service : ''}
          onChange={(e) => pickMethod(e.target.value, '')}
          className={`${inputClass} h-7 min-w-[160px] flex-1`}
        >
          <option value="" disabled>
            {cfg.service && !service ? cfg.service : services.length ? 'Choose a service' : 'No services loaded'}
          </option>
          {options.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          aria-label="Method"
          value={method ? cfg.method : ''}
          onChange={(e) => pickMethod(cfg.service, e.target.value)}
          disabled={!service}
          className={`${inputClass} h-7 min-w-[140px]`}
        >
          <option value="" disabled>
            {cfg.method && !method ? cfg.method : 'Method'}
          </option>
          {service?.methods.map((m) => (
            <option key={m.name} value={m.name}>
              {m.name}
            </option>
          ))}
        </select>
        {(method || cfg.method) && (
          <span className="font-mono text-[11px] text-proto-grpc">{kindLabel(method ?? { clientStreaming: !!cfg.clientStreaming, serverStreaming: !!cfg.serverStreaming })}</span>
        )}
      </div>
      {cfg.clientStreaming && !web && <StreamControls tabId={tab.id} />}
      {(entry?.error || cfg.protoFiles?.length || cfg.protoSources?.length || web || method) && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-border px-3 py-1 text-[11px]">
          {entry?.error && (
            <span className="text-danger" role="alert">
              {entry.error}
            </span>
          )}
          {!!cfg.protoFiles?.length && <span className="text-muted" title={cfg.protoFiles.join('\n')}>Schema: {cfg.protoFiles.map(baseName).join(', ')}</span>}
          {!cfg.protoFiles?.length && !!cfg.protoSources?.length && <span className="text-muted">Schema: {cfg.protoSources.map((x) => baseName(x.name)).join(', ')} (saved with the request)</span>}
          {web && !cfg.protoSources?.length && <span className="text-warning">gRPC-Web needs the service's .proto files: Import .proto…</span>}
          {method && (
            <span className="font-mono text-muted">
              {method.inputType} → {method.outputType}
            </span>
          )}
          {method && (
            <button type="button" onClick={() => setBody(tab.id, templateFor(method))} className="font-medium text-secondary hover:text-fg">
              Reset message to template
            </button>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto" aria-label="gRPC message">
        <CodeEditor
          value={tab.request.body}
          onChange={(v) => setBody(tab.id, v)}
          language="json"
          variables={scope}
          placeholder={
            streamOpen ? '{ }  — the next message; Send Message sends it' : cfg.clientStreaming ? '[ { … }, { … } ]  — one element per message (Invoke), or Open Stream to send one at a time' : '{ }  — the request message as JSON'
          }
        />
      </div>
    </div>
  );
}
