import { openSearchPanel } from '@codemirror/search';
import type { EditorView } from '@codemirror/view';
import { BookmarkPlus, Copy, Filter, Search } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { JsonQueryError, queryJson } from '../../lib/jsonQuery';
import { useElapsed } from '../../hooks/useElapsed';
import { useActiveTab, type Tab } from '../../store/useTabStore';
import { saveResponseAsExample } from '../../store/workspace';
import type { HttpResponsePayload } from '../../types/http';
import { CodeEditor } from '../common/CodeEditor';
import { formatBytes, formatMs, METHOD_TEXT, statusTone, TONE_BADGE } from '../common/methodColors';
import { Kbd, mod, Segmented, StripTabs } from '../common/ui';
import { presentError } from './errorStates';
import { ErrorState } from './ErrorState';
import { ScriptConsole } from './ScriptConsole';
import { TestResults } from './TestResults';
import { StreamView } from './StreamView';

type ResTab = 'body' | 'headers' | 'tests' | 'console';
type View = 'pretty' | 'raw';

function looksLikeJson(contentType: string, body: string): boolean {
  if (/[/+]json\b/i.test(contentType)) return true;
  const t = body.trimStart();
  return t.startsWith('{') || t.startsWith('[');
}

export function ResponsePanel() {
  const tab = useActiveTab();
  const [resTab, setResTab] = useState<ResTab>('body');
  const [view, setView] = useState<View>('pretty');
  const [copied, setCopied] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const viewRef = useRef<EditorView | null>(null);
  const response = tab.status === 'success' ? tab.response : null;
  const body = useBodyViews(response);
  const filtered = useFiltered(body, filterOpen ? filter : '');
  const bodyTools = resTab === 'body' && !!response && !response.isBase64;
  if (tab.stream) return <StreamView tab={tab} />;

  const copy = () => {
    if (!response || response.isBase64) return;
    const text = filtered.text ?? (view === 'pretty' ? body.pretty : response.body);
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };

  return (
    <section aria-label="Response" className="flex h-full min-h-0 min-w-0 flex-col">
      <StatusStrip tab={tab} onTests={() => setResTab('tests')} />
      <StripTabs<ResTab>
        tabs={[
          { id: 'body', label: 'Body' },
          { id: 'headers', label: 'Headers', badge: response ? `(${response.headers.length})` : undefined },
          { id: 'tests', label: 'Test Results' },
          ...(tab.script
            ? [{ id: 'console' as const, label: 'Console', badge: tab.script.error ? '•' : tab.script.logs.length ? `(${tab.script.logs.length})` : undefined, badgeAccent: !!tab.script.error }]
            : []),
        ]}
        active={resTab}
        onChange={setResTab}
        right={
          <>
            {bodyTools && body.json && (
              <button
                type="button"
                title="Filter with JSONPath"
                aria-label="Filter with JSONPath"
                aria-pressed={filterOpen}
                onClick={() => setFilterOpen((o) => !o)}
                className={`flex size-[26px] items-center justify-center rounded-sm hover:bg-elevated ${filterOpen ? 'text-accent' : 'text-secondary'}`}
              >
                <Filter size={14} strokeWidth={1.5} />
              </button>
            )}
            {bodyTools && view === 'pretty' && (
              <button
                type="button"
                title="Search (⌘F)"
                aria-label="Search response"
                onClick={() => viewRef.current && openSearchPanel(viewRef.current)}
                className="flex size-[26px] items-center justify-center rounded-sm text-secondary hover:bg-elevated hover:text-fg"
              >
                <Search size={14} strokeWidth={1.5} />
              </button>
            )}
            {resTab === 'body' && (
              <Segmented<View>
                value={view}
                onChange={setView}
                options={[
                  { value: 'pretty', label: 'Pretty' },
                  { value: 'raw', label: 'Raw' },
                ]}
              />
            )}
            {response && !response.isBase64 && (
              <button
                type="button"
                title={tab.savedRequestId ? 'Save as example (used by the mock server)' : 'Save the request to a collection to keep examples'}
                aria-label="Save as Example"
                onClick={() => void saveResponseAsExample(tab.id)}
                className="flex size-[26px] items-center justify-center rounded-sm text-secondary hover:bg-elevated hover:text-fg"
              >
                <BookmarkPlus size={14} strokeWidth={1.5} />
              </button>
            )}
            <button
              type="button"
              title={copied ? 'Copied' : 'Copy response'}
              aria-label="Copy response"
              disabled={!response || response.isBase64}
              onClick={copy}
              className={`flex size-[26px] items-center justify-center rounded-sm hover:bg-elevated disabled:opacity-45 ${
                copied ? 'text-success' : 'text-secondary'
              }`}
            >
              <Copy size={14} strokeWidth={1.5} />
            </button>
          </>
        }
      />
      {bodyTools && body.json && filterOpen && (
        <div className="flex h-[30px] shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
          <span className="label-caps">Filter</span>
          <input
            autoFocus
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setFilter(''), setFilterOpen(false))}
            placeholder="$.data[*].id"
            spellCheck={false}
            aria-label="JSONPath filter"
            className="min-w-0 flex-1 bg-transparent font-code text-[12px] text-fg outline-none placeholder:text-muted"
          />
          {filtered.error ? (
            <span className="truncate font-mono text-[11px] text-danger">{filtered.error}</span>
          ) : (
            filtered.count !== null && <span className="font-mono text-[11px] text-muted">{filtered.count} {filtered.count === 1 ? 'match' : 'matches'}</span>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <ResponseContent
          tab={tab}
          resTab={resTab}
          view={view}
          body={filtered.text !== null ? { ...body, pretty: filtered.text, raw: filtered.raw ?? body.raw } : body}
          onView={(v) => (viewRef.current = v)}
        />
      </div>
    </section>
  );
}

function useBodyViews(response: HttpResponsePayload | null) {
  return useMemo(() => {
    if (!response || response.isBase64) return { json: false, pretty: '', raw: '' };
    const json = looksLikeJson(response.contentType, response.body);
    if (!json) return { json, pretty: response.body, raw: response.body };
    try {
      const parsed: unknown = JSON.parse(response.body);
      return { json, pretty: JSON.stringify(parsed, null, 2), raw: JSON.stringify(parsed) };
    } catch {
      return { json: false, pretty: response.body, raw: response.body };
    }
  }, [response]);
}

/** Applies a JSONPath filter to the parsed body; `text` is null when no filter is active. */
function useFiltered(body: ReturnType<typeof useBodyViews>, path: string) {
  return useMemo(() => {
    const none = { text: null as string | null, raw: null as string | null, count: null as number | null, error: null as string | null };
    if (!path.trim() || !body.json) return none;
    try {
      const matches = queryJson(JSON.parse(body.raw), path);
      return { text: JSON.stringify(matches, null, 2), raw: JSON.stringify(matches), count: matches.length, error: null };
    } catch (e) {
      return { ...none, error: e instanceof JsonQueryError ? e.message : 'Invalid JSON' };
    }
  }, [body, path]);
}

function StatusStrip({ tab, onTests }: { tab: Tab; onTests(): void }) {
  const elapsed = useElapsed(tab.status === 'loading' ? tab.startedAt : null);
  return (
    <div className="flex h-[34px] shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap border-b border-border bg-surface px-3 font-code text-[12px]">
      {tab.status === 'loading' && (
        <>
          <span className="font-sans text-secondary">Sending…</span>
          <span>{formatMs(elapsed)}</span>
        </>
      )}
      {tab.status === 'success' && tab.response && (
        <>
          <span
            className={`inline-flex h-5 items-center rounded-sm px-[7px] font-semibold ${
              TONE_BADGE[tab.request.protocol === 'grpc' ? (tab.response.status === 0 ? 'success' : 'danger') : statusTone(tab.response.status)]
            }`}
          >
            {tab.request.protocol === 'grpc' ? tab.response.statusText : `${tab.response.status} ${tab.response.statusText}`}
          </span>
          <span>{formatMs(tab.response.timeMs)}</span>
          <span>{formatBytes(tab.response.sizeBytes)}</span>
          {tab.sent?.verifySsl === false && <span className="text-warning">SSL verify off</span>}
          <div className="flex-1" />
          {tab.testRun && (
            <button
              type="button"
              onClick={onTests}
              className={`inline-flex h-5 items-center rounded-sm px-[7px] font-mono text-[11px] font-semibold hover:brightness-125 ${
                tab.testRun.failed ? 'bg-danger-bg text-danger' : 'bg-success-bg text-success'
              }`}
            >
              Tests {tab.testRun.passed}/{tab.testRun.results.length} Passed
            </button>
          )}
        </>
      )}
      {(tab.status === 'error' || tab.status === 'cancelled') && tab.error && (
        <>
          <span
            className={`inline-flex h-5 items-center rounded-sm px-[7px] font-semibold ${
              TONE_BADGE[presentError(tab.error.code, tab.error.timeoutMs).tone]
            }`}
          >
            {presentError(tab.error.code, tab.error.timeoutMs).label}
          </span>
          <span className="font-sans text-secondary">No response</span>
          <span>{formatMs(tab.error.elapsedMs)}</span>
        </>
      )}
      {tab.status === 'idle' && <span className="font-sans text-muted">Response</span>}
    </div>
  );
}

function ResponseContent({
  tab,
  resTab,
  view,
  body,
  onView,
}: {
  tab: Tab;
  resTab: ResTab;
  view: View;
  body: ReturnType<typeof useBodyViews>;
  onView(view: EditorView | null): void;
}) {
  const elapsed = useElapsed(tab.status === 'loading' ? tab.startedAt : null);

  if (resTab === 'console') return <ScriptConsole script={tab.script} />;

  if (tab.status === 'loading') {
    return (
      <div className="flex flex-col gap-2.5 p-4 font-code text-[12px]">
        <div className="flex gap-2 overflow-hidden whitespace-nowrap">
          <span className={`font-semibold ${METHOD_TEXT[tab.request.method]}`}>{tab.request.method}</span>
          <span className="truncate text-secondary">{tab.sent?.url ?? tab.request.url}</span>
        </div>
        <div className="h-0.5 w-60 max-w-full overflow-hidden rounded-[1px] bg-elevated">
          <div className="h-full w-[30%] animate-indeterminate bg-accent" />
        </div>
        <span className="text-muted">Waiting for response · {formatMs(elapsed)}</span>
      </div>
    );
  }
  if ((tab.status === 'error' || tab.status === 'cancelled') && tab.error) {
    return <ErrorState error={tab.error} tabId={tab.id} />;
  }
  const response = tab.status === 'success' ? tab.response : null;
  if (!response) {
    return (
      <div className="flex flex-col gap-1.5 p-4">
        <span className="font-medium text-secondary">No response yet</span>
        <span className="flex flex-wrap items-center gap-1.5 text-muted">
          Send the request to see status, headers and body <Kbd>{mod('↵')}</Kbd>
        </span>
      </div>
    );
  }

  if (resTab === 'tests') return <TestResults run={tab.testRun} captured={tab.captured} />;

  if (resTab === 'headers') {
    return (
      <div role="table">
        {response.headers.map((h, i) => (
          <div
            key={`${h.key}-${i}`}
            role="row"
            className="grid min-h-[30px] grid-cols-[minmax(0,220px)_minmax(0,1fr)] items-center gap-3 border-b border-border px-3 py-1 font-code text-[12px] hover:bg-surface"
          >
            <span className="truncate text-syn-key">{h.key}</span>
            <span className="select-text break-all">{h.value}</span>
          </div>
        ))}
      </div>
    );
  }

  if (response.isBase64) {
    return response.contentType.startsWith('image/') ? (
      <div className="flex h-full items-center justify-center p-4">
        <img src={`data:${response.contentType};base64,${response.body}`} alt="Response" className="max-h-full max-w-full" />
      </div>
    ) : (
      <div className="px-3 py-2.5 text-muted">
        Binary response · <span className="font-mono">{response.contentType || 'application/octet-stream'}</span> ·{' '}
        {formatBytes(response.sizeBytes)}
      </div>
    );
  }
  if (response.body === '') {
    return <div className="px-3 py-2.5 text-muted">Response body is empty.</div>;
  }
  if (view === 'raw') {
    return <div className="select-text whitespace-pre-wrap break-all px-3 py-2.5 font-code text-[12px] leading-5">{body.raw}</div>;
  }
  return <CodeEditor value={body.pretty} language={body.json ? 'json' : 'text'} readOnly onView={onView} />;
}
