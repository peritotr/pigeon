import { BookmarkPlus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { newRowId } from '../../lib/urlParams';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useActiveTab } from '../../store/useTabStore';
import { setRequestExamples } from '../../store/workspace';
import type { KeyValueRow } from '../../types/http';
import type { ResponseExample } from '../../types/workspace';
import { CodeEditor } from '../common/CodeEditor';
import { KeyValueTable } from '../common/KeyValueTable';
import { statusTone, TONE_TEXT } from '../common/methodColors';

const SAVE_DELAY_MS = 400;

type Draft = ResponseExample & { rows: KeyValueRow[] };

const toDraft = (e: ResponseExample): Draft => ({
  ...e,
  rows: [...e.headers.map((h) => ({ id: newRowId(), key: h.key, value: h.value, enabled: true })), { id: newRowId(), key: '', value: '', enabled: true }],
});
const fromDraft = ({ rows, ...e }: Draft): ResponseExample => ({
  ...e,
  headers: rows.filter((r) => r.enabled && r.key.trim()).map((r) => ({ key: r.key, value: r.value })),
});

/** Examples tab: the saved responses a mock server returns for this request. */
export function ExamplesPanel() {
  const tab = useActiveTab();
  const savedId = tab.savedRequestId;
  const isSaved = useCollectionStore((s) => !!savedId && s.requests.some((r) => r.id === savedId));
  if (!savedId || !isSaved) {
    return (
      <div className="flex flex-col gap-1.5 px-3 py-3">
        <span className="font-medium text-secondary">Examples belong to saved requests</span>
        <span className="text-muted">Save this request to a collection, then keep responses as examples. The mock server answers with them.</span>
      </div>
    );
  }
  return <ExamplesEditor key={savedId} savedId={savedId} />;
}

const NO_EXAMPLES: ResponseExample[] = [];

function ExamplesEditor({ savedId }: { savedId: string }) {
  // The saved request is the source of truth.
  const stored = useCollectionStore((s) => s.requests.find((r) => r.id === savedId)?.request.examples ?? NO_EXAMPLES);
  const [initial] = useState(stored);
  const [drafts, setDrafts] = useState<Draft[]>(() => initial.map(toDraft));
  const [selectedId, setSelectedId] = useState<string | null>(initial[0]?.id ?? null);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(drafts);
  latest.current = drafts;

  // New examples saved from the response panel show up here.
  const external = stored;
  const externalKey = external.map((e) => e.id).join(',');
  useEffect(() => {
    setDrafts((d) => {
      const known = new Set(d.map((x) => x.id));
      const added = external.filter((e) => !known.has(e.id));
      if (!added.length) return d;
      setSelectedId(added[added.length - 1].id);
      return [...d, ...added.map(toDraft)];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalKey]);

  const flush = () => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    void setRequestExamples(savedId, latest.current.map(fromDraft));
  };
  useEffect(() => () => {
    if (pending.current) flush();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commit = (next: Draft[], immediate = false) => {
    setDrafts(next);
    latest.current = next;
    if (pending.current) clearTimeout(pending.current);
    if (immediate) flush();
    else pending.current = setTimeout(flush, SAVE_DELAY_MS);
  };
  const patch = (id: string, p: Partial<Draft>) => commit(drafts.map((d) => (d.id === id ? { ...d, ...p } : d)));
  const remove = (id: string) => {
    const next = drafts.filter((d) => d.id !== id);
    if (selectedId === id) setSelectedId(next[0]?.id ?? null);
    commit(next, true);
  };

  if (!drafts.length) {
    return (
      <div className="flex flex-col gap-1.5 px-3 py-3">
        <span className="font-medium text-secondary">No examples yet</span>
        <span className="flex flex-wrap items-center gap-1 text-muted">
          Send the request, then click <BookmarkPlus size={13} className="inline text-secondary" /> <span className="text-secondary">Save as Example</span> in the response panel.
        </span>
      </div>
    );
  }

  const current = drafts.find((d) => d.id === selectedId) ?? drafts[0];
  const contentType = current.rows.find((r) => r.key.toLowerCase() === 'content-type')?.value ?? '';
  const isJson = /json/i.test(contentType) || /^\s*[[{]/.test(current.body);

  return (
    <div className="flex h-full min-h-0">
      <ul aria-label="Examples" className="w-[180px] shrink-0 overflow-auto border-r border-border py-1">
        {drafts.map((d) => (
          <li key={d.id}>
            <button
              type="button"
              aria-current={d.id === current.id}
              onClick={() => setSelectedId(d.id)}
              className={`group flex h-7 w-full items-center gap-2 px-2.5 text-left hover:bg-elevated ${d.id === current.id ? 'bg-elevated text-fg' : 'text-secondary'}`}
            >
              <span className={`w-8 shrink-0 font-mono text-[11px] ${TONE_TEXT[statusTone(d.status)]}`}>{d.status}</span>
              <span className="min-w-0 flex-1 truncate">{d.name}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-2">
          <input
            value={current.name}
            aria-label="Example name"
            spellCheck={false}
            onChange={(e) => patch(current.id, { name: e.target.value })}
            onBlur={() => !current.name.trim() && patch(current.id, { name: `${current.status}` })}
            className="h-7 min-w-0 flex-1 rounded-sm border border-transparent bg-transparent px-1.5 text-[12px] font-medium outline-none hover:border-border focus:border-accent"
          />
          <label className="flex items-center gap-1.5 text-[11px] text-muted">
            Status
            <input
              value={String(current.status)}
              inputMode="numeric"
              aria-label="Example status"
              onChange={(e) => {
                const n = Number(e.target.value.replace(/\D/g, '').slice(0, 3));
                if (n >= 100 && n <= 599) patch(current.id, { status: n });
              }}
              className={`h-7 w-14 rounded-sm border border-border bg-elevated px-1.5 text-right font-code text-[12px] outline-none focus:border-accent ${TONE_TEXT[statusTone(current.status)]}`}
            />
          </label>
          <button
            type="button"
            title="Delete example"
            aria-label="Delete example"
            onClick={() => remove(current.id)}
            className="flex size-7 items-center justify-center rounded-sm text-muted hover:bg-elevated hover:text-danger"
          >
            <Trash2 size={14} strokeWidth={1.5} />
          </button>
        </div>
        <div className="max-h-[40%] shrink-0 overflow-auto border-b border-border">
          <KeyValueTable rows={current.rows} onChange={(rows) => patch(current.id, { rows })} keyPlaceholder="Header" />
        </div>
        <div className="min-h-0 flex-1">
          <CodeEditor key={current.id} value={current.body} onChange={(body) => patch(current.id, { body })} language={isJson ? 'json' : 'text'} placeholder="Response body" />
        </div>
      </div>
    </div>
  );
}
