import { useState } from 'react';
import type { CaptureResult, TestRun } from '../../types/assertions';
import { maskSecret } from '../../lib/variableResolver';
import { Segmented } from '../common/ui';

type Filter = 'all' | 'passed' | 'failed';

/** Test Results tab (design § 6): summary strip + one row per rule; failed rows start expanded. */
export function TestResults({ run, captured = [] }: { run: TestRun | null; captured?: CaptureResult[] }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [toggled, setToggled] = useState<Set<string>>(new Set());

  if (!run) {
    return captured.length ? (
      <Captured captured={captured} />
    ) : (
      <div className="flex flex-col gap-1.5 p-4">
        <span className="font-medium text-secondary">No tests for this request</span>
        <span className="text-muted">Add assertions in the request's Tests tab; they run after every response.</span>
      </div>
    );
  }

  const rows = run.results.filter((r) => filter === 'all' || (filter === 'passed' ? r.pass : !r.pass));
  return (
    <div>
      <div className="flex h-[34px] items-center gap-3 border-b border-border px-3 font-code text-[12px]">
        <span className="text-success">{run.passed} Passed</span>
        <span className={run.failed ? 'text-danger' : 'text-muted'}>{run.failed} Failed</span>
        <span className="text-muted">{run.durationMs} ms</span>
        <div className="flex-1" />
        <Segmented<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'passed', label: 'Passed' },
            { value: 'failed', label: 'Failed' },
          ]}
        />
      </div>
      {rows.map((r) => {
        // Failed rows default open; clicking flips the default.
        const open = r.pass ? toggled.has(r.id) : !toggled.has(r.id);
        return (
          <div key={r.id} className="border-b border-border">
            <button
              type="button"
              aria-expanded={open}
              onClick={() =>
                setToggled((t) => {
                  const n = new Set(t);
                  if (n.has(r.id)) n.delete(r.id);
                  else n.add(r.id);
                  return n;
                })
              }
              className="flex h-8 w-full items-center gap-2.5 px-3 text-left hover:bg-surface"
            >
              <span
                className={`inline-flex h-[18px] w-10 shrink-0 items-center justify-center rounded-sm font-mono text-[10px] font-semibold ${
                  r.pass ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'
                }`}
              >
                {r.pass ? 'PASS' : 'FAIL'}
              </span>
              <span className="min-w-0 flex-1 truncate">{r.label}</span>
              <span className="text-[9px] text-muted">{open ? '▾' : '▸'}</span>
            </button>
            {open && (
              <div className="pb-2 pl-[62px] pr-3 font-code text-[12px] text-secondary">
                Expected: {r.expectedText} — Actual: <span className={r.pass ? 'text-success' : 'text-danger'}>{r.actualText}</span>
              </div>
            )}
          </div>
        );
      })}
      {rows.length === 0 && <div className="px-3 py-2.5 text-muted">No {filter} tests.</div>}
      {captured.length > 0 && <Captured captured={captured} />}
    </div>
  );
}

function Captured({ captured }: { captured: CaptureResult[] }) {
  return (
    <div>
      <div className="label-caps flex h-[30px] items-center border-b border-border px-3">Captured variables</div>
      {captured.map((c) => (
        <div key={c.id} className="flex h-8 items-center gap-2.5 border-b border-border px-3 font-code text-[12px]">
          <span
            className={`inline-flex h-[18px] w-10 shrink-0 items-center justify-center rounded-sm font-mono text-[10px] font-semibold ${
              c.ok ? 'bg-success-bg text-success' : 'bg-danger-bg text-danger'
            }`}
          >
            {c.ok ? 'SET' : 'MISS'}
          </span>
          <span className="text-variable">{`{{${c.variable}}}`}</span>
          <span className="min-w-0 flex-1 truncate text-secondary">{c.ok ? (c.value.length > 24 ? maskSecret(c.value) : c.value) : c.error}</span>
          {c.environment && <span className="shrink-0 font-sans text-[11px] text-muted">→ {c.environment}</span>}
        </div>
      ))}
    </div>
  );
}
