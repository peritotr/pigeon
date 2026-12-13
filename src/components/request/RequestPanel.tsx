import { Columns2, Rows2 } from 'lucide-react';
import { useState } from 'react';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useActiveTab, useTabStore } from '../../store/useTabStore';
import { useUiStore } from '../../store/useUiStore';
import type { KeyValueRow } from '../../types/http';
import { KeyValueTable } from '../common/KeyValueTable';
import { IconButton, StripTabs } from '../common/ui';
import { AuthPanel } from './AuthPanel';
import { BodyEditor } from './BodyEditor';
import { ExamplesPanel } from './ExamplesPanel';
import { GrpcPanel } from './GrpcPanel';
import { PreRequestPanel } from './PreRequestPanel';
import { TestsPanel } from './TestsPanel';
import { WsMessagePanel } from './WsMessagePanel';

type Tab = 'params' | 'headers' | 'auth' | 'body' | 'script' | 'tests' | 'examples' | 'message' | 'grpc';

const count = (rows: KeyValueRow[]) => rows.filter((r) => r.enabled && r.key !== '').length;

export function RequestPanel() {
  const active = useActiveTab();
  const ws = active.request.protocol === 'ws';
  const isGrpc = active.request.protocol === 'grpc';
  const [chosen, setTab] = useState<Tab>(ws ? 'message' : 'params');
  // Switching to WebSocket opens the message composer.
  const [lastWs, setLastWs] = useState(ws);
  if (ws !== lastWs) {
    setLastWs(ws);
    if (ws) setTab('message');
  }
  // Tabs that don't exist for the protocol fall back to the protocol's first tab.
  const tab: Tab = ws
    ? chosen === 'params' || chosen === 'message' ? chosen : 'message'
    : isGrpc
      ? ['grpc', 'headers', 'auth', 'script', 'tests'].includes(chosen) ? chosen : 'grpc'
      : chosen === 'message' || chosen === 'grpc' ? 'params' : chosen;
  const setParams = useTabStore((s) => s.setParams);
  const setHeaders = useTabStore((s) => s.setHeaders);
  const splitDirection = useUiStore((s) => s.splitDirection);
  const toggleSplit = useUiStore((s) => s.toggleSplitDirection);
  const { params, headers, bodyMode, auth, tests } = active.request;
  const n = (rows: KeyValueRow[]) => (count(rows) ? `(${count(rows)})` : undefined);
  const exampleCount = useCollectionStore((s) => (active.savedRequestId ? (s.requests.find((r) => r.id === active.savedRequestId)?.request.examples?.length ?? 0) : 0));

  return (
    <section aria-label="Request" className="flex h-full min-h-0 min-w-0 flex-col">
      <StripTabs<Tab>
        tabs={ws ? [
          { id: 'message', label: 'Message' },
          { id: 'params', label: 'Params', badge: n(params) },
        ] : isGrpc ? [
          { id: 'grpc', label: 'Message' },
          { id: 'headers', label: 'Metadata', badge: n(headers) },
          { id: 'auth', label: 'Auth', badge: auth.type !== 'none' && auth.type !== 'inherit' ? '•' : undefined, badgeAccent: true },
          { id: 'script', label: 'Pre-request', badge: active.request.preRequestScript?.trim() ? '•' : undefined, badgeAccent: true },
          { id: 'tests', label: 'Tests', badge: tests.length + (active.request.captures?.length ?? 0) ? `(${tests.length + (active.request.captures?.length ?? 0)})` : undefined },
        ] : [
          { id: 'params', label: 'Params', badge: n(params) },
          { id: 'headers', label: 'Headers', badge: n(headers) },
          { id: 'auth', label: 'Auth', badge: auth.type !== 'none' && auth.type !== 'inherit' ? '•' : undefined, badgeAccent: true },
          { id: 'body', label: 'Body', badge: bodyMode !== 'none' ? '•' : undefined, badgeAccent: true },
          { id: 'script', label: 'Pre-request', badge: active.request.preRequestScript?.trim() ? '•' : undefined, badgeAccent: true },
          { id: 'tests', label: 'Tests', badge: tests.length + (active.request.captures?.length ?? 0) ? `(${tests.length + (active.request.captures?.length ?? 0)})` : undefined },
          { id: 'examples', label: 'Examples', badge: exampleCount ? `(${exampleCount})` : undefined },
        ]}
        active={tab}
        onChange={setTab}
        right={
          <IconButton title="Toggle split direction" aria-label="Toggle split direction" onClick={toggleSplit}>
            {splitDirection === 'row' ? <Columns2 size={14} strokeWidth={1.5} /> : <Rows2 size={14} strokeWidth={1.5} />}
          </IconButton>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === 'params' && <KeyValueTable rows={params} onChange={(rows) => setParams(active.id, rows)} />}
        {tab === 'headers' && (
          <KeyValueTable rows={headers} onChange={(rows) => setHeaders(active.id, rows)} keyPlaceholder={isGrpc ? 'Metadata key' : 'Header'} />
        )}
        {tab === 'auth' && <AuthPanel />}
        {tab === 'body' && <BodyEditor />}
        {tab === 'script' && <PreRequestPanel />}
        {tab === 'tests' && <TestsPanel />}
        {tab === 'examples' && <ExamplesPanel />}
        {tab === 'message' && <WsMessagePanel />}
        {tab === 'grpc' && <GrpcPanel />}
      </div>
    </section>
  );
}
