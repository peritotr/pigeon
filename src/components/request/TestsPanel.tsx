import { X } from 'lucide-react';
import { newId } from '../../lib/ids';
import { useActiveTab, useTabStore } from '../../store/useTabStore';
import { OPERATOR_LABELS, SOURCE_LABELS, type Assertion, type AssertionOperator, type AssertionSource, type Capture } from '../../types/assertions';
import { useEnvStore } from '../../store/useEnvStore';
import { GLOBAL_ENV_ID } from '../../types/workspace';
import { Checkbox } from '../common/ui';

const GRID = 'grid grid-cols-[32px_128px_minmax(90px,1fr)_108px_minmax(70px,120px)_30px] items-center gap-x-1.5 pr-1.5';
const CONTROL =
  'h-7 w-full min-w-0 rounded-sm border border-border bg-elevated px-1 text-[12px] text-fg outline-none focus:border-accent';
const FIELD =
  'h-7 w-full min-w-0 rounded-sm border border-border bg-transparent px-1.5 font-code text-[12px] text-fg outline-none placeholder:text-muted focus:border-accent focus:bg-elevated disabled:text-muted';

const PATH_PLACEHOLDER: Partial<Record<AssertionSource, string>> = { jsonpath: '$.data.id', header: 'content-type' };

export function TestsPanel() {
  const tab = useActiveTab();
  const setTests = useTabStore((s) => s.setTests);
  const tests = tab.request.tests;
  const update = (id: string, patch: Partial<Assertion>) => setTests(tab.id, tests.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const add = () =>
    setTests(tab.id, [...tests, { id: newId(), enabled: true, source: 'status', path: '', operator: 'equals', expected: '200' }]);

  return (
    <div className="min-w-[540px]">
      <div className={`${GRID} label-caps h-[26px] border-b border-border`}>
        <span />
        <span>Source</span>
        <span>Property / Path</span>
        <span>Operator</span>
        <span>Expected</span>
        <span />
      </div>
      {tests.length === 0 && (
        <div className="px-3 py-2.5 text-muted">No assertions yet. They run automatically after every response.</div>
      )}
      {tests.map((t) => {
        const pathOff = t.source === 'status' || t.source === 'time';
        const expOff = t.operator === 'exists';
        return (
          <div key={t.id} className={`${GRID} h-[34px] border-b border-border hover:bg-surface ${t.enabled ? '' : 'opacity-50'}`}>
            <span className="flex justify-center">
              <Checkbox checked={t.enabled} onChange={(enabled) => update(t.id, { enabled })} label="Enabled" />
            </span>
            <select
              aria-label="Source"
              value={t.source}
              onChange={(e) => update(t.id, { source: e.target.value as AssertionSource })}
              className={CONTROL}
            >
              {(Object.keys(SOURCE_LABELS) as AssertionSource[]).map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABELS[s]}
                </option>
              ))}
            </select>
            <input
              aria-label="Property or path"
              value={pathOff ? '—' : t.path}
              disabled={pathOff}
              spellCheck={false}
              placeholder={PATH_PLACEHOLDER[t.source]}
              onChange={(e) => update(t.id, { path: e.target.value })}
              className={FIELD}
            />
            <select
              aria-label="Operator"
              value={t.operator}
              onChange={(e) => update(t.id, { operator: e.target.value as AssertionOperator })}
              className={CONTROL}
            >
              {(Object.keys(OPERATOR_LABELS) as AssertionOperator[]).map((o) => (
                <option key={o} value={o}>
                  {OPERATOR_LABELS[o]}
                </option>
              ))}
            </select>
            <input
              aria-label="Expected"
              value={expOff ? '—' : t.expected}
              disabled={expOff}
              spellCheck={false}
              placeholder={t.source === 'time' ? '100' : ''}
              onChange={(e) => update(t.id, { expected: e.target.value })}
              className={FIELD}
            />
            <button
              type="button"
              title="Remove assertion"
              aria-label="Remove assertion"
              onClick={() => setTests(tab.id, tests.filter((x) => x.id !== t.id))}
              className="flex size-[26px] items-center justify-center rounded-sm text-muted hover:bg-elevated hover:text-danger"
            >
              <X size={13} />
            </button>
          </div>
        );
      })}
      <button type="button" onClick={add} className="flex h-8 items-center px-3 text-[12px] font-medium text-secondary hover:text-fg">
        + Add Assertion
      </button>
      <CapturesTable />
    </div>
  );
}

const CAPTURE_GRID = 'grid grid-cols-[32px_128px_minmax(90px,1fr)_16px_minmax(90px,160px)_30px] items-center gap-x-1.5 pr-1.5';
const CAPTURE_SOURCES: Array<{ value: Capture['source']; label: string }> = [
  { value: 'jsonpath', label: 'JSON Path' },
  { value: 'header', label: 'Header' },
  { value: 'status', label: 'Status Code' },
];

/** "Capture Variables": copies response values into the active environment after each response. */
function CapturesTable() {
  const tab = useActiveTab();
  const setCaptures = useTabStore((s) => s.setCaptures);
  const target = useEnvStore((s) => s.environments.find((e) => e.id === (s.activeId ?? GLOBAL_ENV_ID))?.name ?? 'Global');
  const captures = tab.request.captures ?? [];
  const update = (id: string, patch: Partial<Capture>) => setCaptures(tab.id, captures.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const add = () => setCaptures(tab.id, [...captures, { id: newId(), enabled: true, source: 'jsonpath', path: '$.', variable: '' }]);

  return (
    <div className="mt-2 border-t border-border">
      <div className="flex h-[30px] items-center gap-2 px-3">
        <span className="label-caps">Capture Variables</span>
        <span className="text-[11px] text-muted">
          → saved to <span className="text-secondary">{target}</span> after each response
        </span>
      </div>
      {captures.length > 0 && (
        <div className={`${CAPTURE_GRID} label-caps h-[26px] border-y border-border`}>
          <span />
          <span>Source</span>
          <span>Property / Path</span>
          <span />
          <span>Variable</span>
          <span />
        </div>
      )}
      {captures.map((c) => (
        <div key={c.id} className={`${CAPTURE_GRID} h-[34px] border-b border-border hover:bg-surface ${c.enabled ? '' : 'opacity-50'}`}>
          <span className="flex justify-center">
            <Checkbox checked={c.enabled} onChange={(enabled) => update(c.id, { enabled })} label="Enabled" />
          </span>
          <select aria-label="Capture source" value={c.source} onChange={(e) => update(c.id, { source: e.target.value as Capture['source'] })} className={CONTROL}>
            {CAPTURE_SOURCES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <input
            aria-label="Capture path"
            value={c.source === 'status' ? '—' : c.path}
            disabled={c.source === 'status'}
            spellCheck={false}
            placeholder={c.source === 'header' ? 'x-request-id' : '$.data.token'}
            onChange={(e) => update(c.id, { path: e.target.value })}
            className={FIELD}
          />
          <span className="text-center text-muted">→</span>
          <input
            aria-label="Variable name"
            value={c.variable}
            spellCheck={false}
            placeholder="token"
            onChange={(e) => update(c.id, { variable: e.target.value })}
            className={`${FIELD} text-syn-key`}
          />
          <button
            type="button"
            title="Remove capture"
            aria-label="Remove capture"
            onClick={() => setCaptures(tab.id, captures.filter((x) => x.id !== c.id))}
            className="flex size-[26px] items-center justify-center rounded-sm text-muted hover:bg-elevated hover:text-danger"
          >
            <X size={13} />
          </button>
        </div>
      ))}
      <button type="button" onClick={add} className="flex h-8 items-center px-3 text-[12px] font-medium text-secondary hover:text-fg">
        + Add Capture
      </button>
    </div>
  );
}
