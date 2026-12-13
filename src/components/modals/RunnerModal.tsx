import { Download, FileSpreadsheet, Play, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { files } from '../../lib/platform';
import { iterationCount, MAX_ITERATIONS, parseRunData, type RunData } from '../../lib/runData';
import { requestsInRunOrder, stepKey, summarize, type RunStep } from '../../lib/runner';
import { runCollection, type RunHandle } from '../../store/collectionRunner';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useEnvStore } from '../../store/useEnvStore';
import { useUiStore } from '../../store/useUiStore';
import { exportRunReport } from '../../store/workspace';
import { GLOBAL_ENV_ID } from '../../types/workspace';
import { formatMs, METHOD_TEXT, shortMethod, statusTone, TONE_TEXT } from '../common/methodColors';
import { Button, Checkbox } from '../common/ui';
import { Modal } from './Modal';

export function RunnerModal() {
  const open = useUiStore((s) => s.modal === 'runner');
  const target = useUiStore((s) => s.runnerTargetId);
  if (!open || !target) return null;
  return <Runner key={target} targetId={target} />;
}

const BADGE: Record<RunStep['status'], { label: string; cls: string }> = {
  pending: { label: 'WAIT', cls: 'bg-elevated text-muted' },
  running: { label: 'RUN', cls: 'bg-accent/15 text-variable' },
  passed: { label: 'PASS', cls: 'bg-success-bg text-success' },
  failed: { label: 'FAIL', cls: 'bg-danger-bg text-danger' },
  error: { label: 'ERR', cls: 'bg-danger-bg text-danger' },
  skipped: { label: 'SKIP', cls: 'bg-elevated text-muted' },
  cancelled: { label: 'STOP', cls: 'bg-warning-bg text-warning' },
};

/** Collection Runner: runs a collection/folder in order with tests and captures. */
function Runner({ targetId }: { targetId: string }) {
  const close = useUiStore((s) => s.closeModal);
  const collections = useCollectionStore((s) => s.collections);
  const requests = useCollectionStore((s) => s.requests);
  const envName = useEnvStore((s) => s.environments.find((e) => e.id === s.activeId && e.id !== GLOBAL_ENV_ID)?.name ?? 'No Environment');
  const root = collections.find((c) => c.id === targetId);
  const items = useMemo(() => requestsInRunOrder(collections, requests, targetId), [collections, requests, targetId]);

  const [selected, setSelected] = useState<Set<string>>(() => new Set(items.map((i) => i.request.id)));
  const [delayMs, setDelayMs] = useState('0');
  const [stopOnFailure, setStopOnFailure] = useState(false);
  const [iterations, setIterations] = useState('');
  const [data, setData] = useState<RunData | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [steps, setSteps] = useState<RunStep[] | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const handle = useRef<RunHandle | null>(null);
  const running = steps !== null && durationMs === null;

  useEffect(() => () => handle.current?.cancel(), []);

  const start = () => {
    const chosen = items.filter((i) => selected.has(i.request.id));
    if (!chosen.length) return;
    setDurationMs(null);
    setStartedAt(Date.now());
    setOpen(new Set());
    handle.current = runCollection(
      chosen,
      { delayMs: Math.max(0, Number(delayMs) || 0), stopOnFailure, iterations: plannedIterations, data },
      setSteps,
    );
    void handle.current.done.then((r) => {
      setSteps(r.steps);
      setDurationMs(r.durationMs);
      // Failed steps start expanded.
      setOpen(new Set(r.steps.filter((s) => s.status === 'failed' || s.status === 'error').map(stepKey)));
    });
  };

  const plannedIterations = iterationCount(Number(iterations) || undefined, data);

  const chooseData = async () => {
    try {
      const text = await files.openTextFile(['csv', 'json']);
      if (text === null) return;
      setData(parseRunData(text));
      setDataError(null);
    } catch (e) {
      setData(null);
      setDataError(e instanceof Error ? e.message : String(e));
    }
  };

  const summary = steps && durationMs !== null ? summarize(steps, durationMs) : null;

  const openExportMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!steps || durationMs === null) return;
    const report = { name: root?.name ?? 'Collection', environment: envName, startedAt, durationMs, steps };
    const r = e.currentTarget.getBoundingClientRect();
    useUiStore.getState().openContextMenu(r.left, r.top - 72, [
      { label: 'JUnit XML (for CI)', onSelect: () => void exportRunReport(report, 'xml') },
      { label: 'HTML Report', onSelect: () => void exportRunReport(report, 'html') },
    ]);
  };
  const doneCount = steps?.filter((s) => !['pending', 'running'].includes(s.status)).length ?? 0;

  return (
    <Modal
      title={
        <>
          Run
          <span className="truncate font-normal text-secondary">{root?.name ?? 'Collection'}</span>
          <span className="font-mono text-[11px] font-normal text-muted">{items.length} requests</span>
        </>
      }
      onClose={() => {
        handle.current?.cancel();
        close();
      }}
      width={880}
      height={640}
      padded={false}
      footerLeft={
        summary ? (
          <span className="font-mono text-[11px]">
            <span className="text-success">{summary.passed} passed</span>
            <span className="text-muted"> · </span>
            <span className={summary.failed ? 'text-danger' : 'text-muted'}>{summary.failed} failed</span>
            <span className="text-muted"> · </span>
            <span className={summary.errors ? 'text-danger' : 'text-muted'}>{summary.errors} errors</span>
            {summary.skipped > 0 && <span className="text-muted"> · {summary.skipped} skipped</span>}
            <span className="text-muted"> · {formatMs(summary.durationMs)}</span>
          </span>
        ) : running ? (
          <span className="font-mono text-[11px] text-secondary">
            Running {Math.min(doneCount + 1, steps?.length ?? 0)} / {steps?.length}
          </span>
        ) : (
          <span className="text-[11px] text-muted">
            Environment: <span className="text-secondary">{envName}</span>
            {plannedIterations > 1 && (
              <>
                {' · '}
                <span className="text-secondary">{plannedIterations} iterations</span>
              </>
            )}
          </span>
        )
      }
      footer={
        <>
          <Button
            onClick={() => {
              handle.current?.cancel();
              close();
            }}
          >
            Close
          </Button>
          {summary && (
            <Button onClick={openExportMenu} aria-haspopup="menu">
              <Download size={12} strokeWidth={2} /> Export Report
            </Button>
          )}
          {running ? (
            <Button variant="danger" onClick={() => handle.current?.cancel()}>
              Cancel Run
            </Button>
          ) : (
            <Button variant="primary" onClick={start} disabled={selected.size === 0}>
              <Play size={12} strokeWidth={2} /> {steps ? 'Run Again' : `Run ${selected.size}${plannedIterations > 1 ? ` × ${plannedIterations}` : ''}`}
            </Button>
          )}
        </>
      }
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[34px] shrink-0 items-center gap-4 border-b border-border bg-surface px-3">
          <label className="flex items-center gap-2 text-secondary">
            Delay
            <input
              value={delayMs}
              disabled={running}
              inputMode="numeric"
              aria-label="Delay between requests in milliseconds"
              onChange={(e) => setDelayMs(e.target.value.replace(/[^0-9]/g, ''))}
              className="h-6 w-16 rounded-sm border border-border bg-elevated px-1.5 text-right font-code text-[12px] outline-none focus:border-accent"
            />
            <span className="font-mono text-[11px] text-muted">ms</span>
          </label>
          <label className="flex items-center gap-2 text-secondary">
            Iterations
            <input
              value={iterations}
              disabled={running}
              inputMode="numeric"
              placeholder={String(data?.rows.length ?? 1)}
              aria-label="Iterations"
              onChange={(e) => {
                const digits = e.target.value.replace(/[^0-9]/g, '');
                setIterations(digits && Number(digits) > MAX_ITERATIONS ? String(MAX_ITERATIONS) : digits);
              }}
              className="h-6 w-14 rounded-sm border border-border bg-elevated px-1.5 text-right font-code text-[12px] outline-none placeholder:text-muted focus:border-accent"
            />
          </label>
          {data ? (
            <span className="flex min-w-0 items-center gap-1.5 text-secondary" title={data.columns.join(', ')}>
              <FileSpreadsheet size={13} strokeWidth={1.75} className="shrink-0 text-variable" />
              <span className="font-mono text-[11px]">{data.rows.length} {data.rows.length === 1 ? 'row' : 'rows'}</span>
              <span className="min-w-0 max-w-[160px] truncate font-mono text-[11px] text-muted">{data.columns.join(', ')}</span>
              {!running && (
                <button type="button" aria-label="Remove data file" onClick={() => setData(null)} className="text-muted hover:text-fg">
                  <X size={12} strokeWidth={2} />
                </button>
              )}
            </span>
          ) : (
            <button
              type="button"
              disabled={running}
              onClick={() => void chooseData()}
              className="flex items-center gap-1.5 text-[12px] font-medium text-secondary hover:text-fg disabled:opacity-50"
              title="CSV with a header row, or a JSON array of objects. Each row is one iteration; columns become {{variables}}."
            >
              <FileSpreadsheet size={13} strokeWidth={1.75} /> Data File…
            </button>
          )}
          {dataError && <span className="min-w-0 truncate text-[11px] text-danger" role="alert" title={dataError}>{dataError}</span>}
          <div className="flex items-center gap-2 text-secondary">
            <Checkbox checked={stopOnFailure} onChange={setStopOnFailure} label="Stop on first failure" />
            <span className="cursor-pointer" onClick={() => setStopOnFailure((v) => !v)}>
              Stop on first failure
            </span>
          </div>
          <div className="flex-1" />
          {!steps && (
            <button
              type="button"
              onClick={() => setSelected(selected.size === items.length ? new Set() : new Set(items.map((i) => i.request.id)))}
              className="text-[12px] font-medium text-secondary hover:text-fg"
            >
              {selected.size === items.length ? 'Deselect all' : 'Select all'}
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          {items.length === 0 && <div className="px-3 py-2.5 text-muted">This collection has no requests.</div>}
          {!steps &&
            items.map(({ request, folder }) => (
              <div key={request.id} className="flex h-8 items-center gap-2.5 border-b border-border px-3 hover:bg-surface">
                <Checkbox
                  checked={selected.has(request.id)}
                  label={`Include ${request.name}`}
                  onChange={(on) =>
                    setSelected((s) => {
                      const n = new Set(s);
                      if (on) n.add(request.id);
                      else n.delete(request.id);
                      return n;
                    })
                  }
                />
                <span className={`w-9 shrink-0 font-mono text-[10px] font-semibold ${METHOD_TEXT[request.request.method]}`}>
                  {shortMethod(request.request.method)}
                </span>
                <span className="min-w-0 truncate">{request.name}</span>
                <span className="truncate text-[11px] text-muted">{folder}</span>
              </div>
            ))}
          {steps?.map((s) => {
            const expandable = s.assertions.length > 0 || !!s.error || s.captured.length > 0 || !!s.logs?.length;
            const key = stepKey(s);
            const isOpen = open.has(key);
            return (
              <div key={key} className="border-b border-border">
                <button
                  type="button"
                  disabled={!expandable}
                  onClick={() =>
                    setOpen((o) => {
                      const n = new Set(o);
                      if (n.has(key)) n.delete(key);
                      else n.add(key);
                      return n;
                    })
                  }
                  className="flex h-8 w-full items-center gap-2.5 px-3 text-left hover:bg-surface disabled:hover:bg-transparent"
                >
                  <span className={`inline-flex h-[18px] w-10 shrink-0 items-center justify-center rounded-sm font-mono text-[10px] font-semibold ${BADGE[s.status].cls}`}>
                    {s.status === 'running' ? (
                      <span className="size-2.5 animate-spin-fast rounded-full border-[1.5px] border-variable/30 border-t-variable" />
                    ) : (
                      BADGE[s.status].label
                    )}
                  </span>
                  <span className={`w-9 shrink-0 font-mono text-[10px] font-semibold ${METHOD_TEXT[s.method]}`}>{shortMethod(s.method)}</span>
                  <span className="min-w-0 truncate">{s.name}</span>
                  {s.iteration !== undefined && <span className="shrink-0 font-mono text-[10px] text-muted">#{s.iteration}</span>}
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted">{s.folder}</span>
                  {s.assertions.length > 0 && (
                    <span className={`shrink-0 font-mono text-[11px] ${s.assertions.every((a) => a.pass) ? 'text-success' : 'text-danger'}`}>
                      {s.assertions.filter((a) => a.pass).length}/{s.assertions.length}
                    </span>
                  )}
                  {s.httpStatus !== undefined && (
                    <span className={`w-9 shrink-0 text-right font-mono text-[11px] ${TONE_TEXT[statusTone(s.httpStatus)]}`}>{s.httpStatus}</span>
                  )}
                  <span className="w-16 shrink-0 text-right font-mono text-[11px] text-muted">{s.timeMs !== undefined ? formatMs(s.timeMs) : ''}</span>
                  {expandable && <span className="w-2 text-[9px] text-muted">{isOpen ? '▾' : '▸'}</span>}
                </button>
                {isOpen && (
                  <div className="flex flex-col gap-1 pb-2 pl-[62px] pr-3 font-code text-[12px]">
                    {s.logs?.map((l, n) => (
                      <span key={`log-${n}`} className="whitespace-pre-wrap break-all text-muted">
                        › {l}
                      </span>
                    ))}
                    {s.url && <span className="truncate text-muted">{s.url}</span>}
                    {s.error && <span className="text-danger">{s.error}</span>}
                    {s.assertions.map((a) => (
                      <span key={a.id} className="text-secondary">
                        <span className={a.pass ? 'text-success' : 'text-danger'}>{a.pass ? '✓' : '✗'}</span> {a.label}
                        {!a.pass && (
                          <>
                            {' '}— Actual: <span className="text-danger">{a.actualText}</span>
                          </>
                        )}
                      </span>
                    ))}
                    {s.captured.map((c) => (
                      <span key={c.id} className="text-secondary">
                        <span className="text-variable">{`{{${c.variable}}}`}</span> {c.ok ? `→ ${c.environment ?? ''}` : `✗ ${c.error}`}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
