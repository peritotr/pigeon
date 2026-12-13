import { useMemo } from 'react';
import { filterHistory, statusValues, toggleStatusValue } from '../../lib/historyFilter';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useUiStore } from '../../store/useUiStore';

const CHIPS: Array<{ value: string; label: string; tone: string }> = [
  { value: '2xx', label: '2xx', tone: 'text-success' },
  { value: '3xx', label: '3xx', tone: 'text-variable' },
  { value: '4xx', label: '4xx', tone: 'text-warning' },
  { value: '5xx', label: '5xx', tone: 'text-danger' },
  { value: 'err', label: 'ERR', tone: 'text-danger' },
];

export const HISTORY_FILTER_HELP = [
  'Filter history — terms are combined:',
  'method:get,post   status:2xx | 404 | >=400 | err',
  'host:api.example   time:>500 | time:>1s',
  'since:30m | 2h | 7d | today   body:"not found"',
].join('\n');

/** Status chips and a match count shown under the filter box in the History view. */
export function HistoryFilterBar() {
  const search = useUiStore((s) => s.search);
  const setSearch = useUiStore((s) => s.setSearch);
  const history = useCollectionStore((s) => s.history);
  const selected = statusValues(search);
  const count = useMemo(() => filterHistory(history, search).length, [history, search]);
  const filtering = search.trim() !== '';

  return (
    <div className="flex items-center gap-1" role="group" aria-label="Response status">
      {CHIPS.map((c) => {
        const on = selected.includes(c.value);
        return (
          <button
            key={c.value}
            type="button"
            aria-pressed={on}
            onClick={() => setSearch(toggleStatusValue(search, c.value))}
            className={`h-[20px] rounded-sm border px-1.5 font-code text-[10px] font-semibold ${
              on ? `border-accent bg-accent/15 ${c.tone}` : 'border-border text-muted hover:text-secondary'
            }`}
          >
            {c.label}
          </button>
        );
      })}
      {filtering && (
        <span className="ml-auto whitespace-nowrap text-[11px] text-muted" aria-live="polite">
          {count} of {history.length}
        </span>
      )}
    </div>
  );
}
