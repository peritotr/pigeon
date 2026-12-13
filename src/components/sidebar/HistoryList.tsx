import { X } from 'lucide-react';
import { useMemo } from 'react';
import { formatClock, groupHistoryByDay } from '../../lib/historyGroups';
import { filterHistory } from '../../lib/historyFilter';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useUiStore } from '../../store/useUiStore';
import { deleteHistoryEntry, openHistoryEntry, previousResponseOf } from '../../store/workspace';
import type { HistoryEntry } from '../../types/workspace';
import type { MenuItem } from '../../store/useUiStore';
import { METHOD_TEXT, shortMethod, statusTone, TONE_TEXT } from '../common/methodColors';

/** "https://api.x.com/v1/users?a=1" → "/v1/users?a=1" (host kept when there is no path). */
function displayPath(url: string): string {
  const stripped = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const slash = stripped.indexOf('/');
  return slash > 0 && slash < stripped.length - 1 ? stripped.slice(slash) : stripped;
}

function historyMenu(h: HistoryEntry): MenuItem[] {
  const ui = useUiStore.getState();
  const items: MenuItem[] = [{ label: 'Open', onSelect: () => openHistoryEntry(h) }];
  if (h.response) {
    const prev = previousResponseOf(h);
    if (prev) items.push({ label: 'Compare with Previous Response', onSelect: () => ui.openDiff(prev.id, h.id) });
    if (ui.compareBaseId && ui.compareBaseId !== h.id) {
      items.push({ label: 'Compare with Selected', onSelect: () => ui.openDiff(ui.compareBaseId as string, h.id) });
    }
    items.push({ label: ui.compareBaseId === h.id ? 'Clear Compare Selection' : 'Select for Compare', onSelect: () => ui.setCompareBase(ui.compareBaseId === h.id ? null : h.id) });
  }
  items.push({ separator: true }, { label: 'Remove', danger: true, onSelect: () => void deleteHistoryEntry(h.id) });
  return items;
}

export function HistoryList() {
  const history = useCollectionStore((s) => s.history);
  const search = useUiStore((s) => s.search);
  const compareBaseId = useUiStore((s) => s.compareBaseId);
  const filtered = useMemo(() => filterHistory(history, search), [history, search]);
  const groups = useMemo(() => groupHistoryByDay(filtered), [filtered]);

  if (history.length === 0) {
    return (
      <div className="flex flex-col gap-1.5 px-3 py-2">
        <span className="font-medium text-secondary">No history yet</span>
        <span className="text-muted">Requests you send appear here.</span>
      </div>
    );
  }
  if (groups.length === 0) return <div className="px-3 py-2 text-muted">No requests match this filter.</div>;

  return (
    <div>
      {groups.map((g) => (
        <section key={g.key}>
          <h3 className="label-caps px-3 pb-1 pt-2">{g.label}</h3>
          <ul>
            {g.entries.map((h) => (
              <li key={h.id}>
                <div
                  tabIndex={0}
                  role="button"
                  title={h.error ? `${h.request.url}\n${h.error}` : h.request.url}
                  onClick={() => openHistoryEntry(h)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    useUiStore.getState().openContextMenu(e.clientX, e.clientY, historyMenu(h));
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && openHistoryEntry(h)}
                  className={`group flex h-[26px] cursor-pointer items-center gap-2 pl-3 pr-2.5 font-code text-[11px] hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-none ${
                    compareBaseId === h.id ? 'shadow-[inset_2px_0_0_var(--color-accent)]' : ''
                  }`}
                >
                  <span className="shrink-0 text-muted">{formatClock(h.createdAt)}</span>
                  <span className={`w-8 shrink-0 text-[10px] font-semibold ${METHOD_TEXT[h.request.method]}`}>
                    {shortMethod(h.request.method)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-secondary">{displayPath(h.request.url)}</span>
                  <span className={`shrink-0 group-hover:hidden ${h.status !== null ? TONE_TEXT[statusTone(h.status)] : 'text-danger'}`}>
                    {h.status ?? 'ERR'}
                  </span>
                  <button
                    type="button"
                    aria-label="Remove from history"
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteHistoryEntry(h.id);
                    }}
                    className="hidden size-4 shrink-0 items-center justify-center rounded-sm text-muted hover:text-danger group-hover:flex"
                  >
                    <X size={12} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
