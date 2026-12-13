import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { bestScore } from '../../lib/fuzzy';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useEnvStore } from '../../store/useEnvStore';
import { useTabStore } from '../../store/useTabStore';
import { useUiStore } from '../../store/useUiStore';
import { openSavedRequest, saveTab, sendOrCancelActive } from '../../store/workspace';
import { GLOBAL_ENV_ID } from '../../types/workspace';
import { requestTag } from '../common/methodColors';
import { mod } from '../common/ui';

interface PaletteItem {
  group: 'REQUESTS' | 'COMMANDS';
  key: string;
  tag: string;
  tagClass: string;
  label: string;
  hint: string;
  search: string[];
  run(): void;
}

export function CommandPalette() {
  const open = useUiStore((s) => s.modal === 'palette');
  if (!open) return null;
  return <Palette />;
}

/** ⌘K palette (design § 2): requests + commands, ↑↓ / ↵ / esc. */
function Palette() {
  const close = useUiStore((s) => s.closeModal);
  const requests = useCollectionStore((s) => s.requests);
  const collections = useCollectionStore((s) => s.collections);
  const environments = useEnvStore((s) => s.environments);
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const items = useMemo(() => {
    const folderName = new Map(collections.map((c) => [c.id, c.name]));
    const ui = useUiStore.getState;
    const then = (fn: () => void) => () => {
      close();
      fn();
    };
    const reqItems: PaletteItem[] = requests.map((r) => ({
      group: 'REQUESTS',
      key: `r:${r.id}`,
      tag: requestTag(r.request).label,
      tagClass: requestTag(r.request).cls,
      label: r.name,
      hint: folderName.get(r.collectionId) ?? '',
      search: [r.name, r.request.url, r.request.method, folderName.get(r.collectionId) ?? ''],
      run: then(() => openSavedRequest(r)),
    }));
    const cmd = (key: string, label: string, hint: string, run: () => void): PaletteItem => ({
      group: 'COMMANDS', key, tag: '›', tagClass: 'text-muted', label, hint, search: [label], run: then(run),
    });
    const activeTab = () => useTabStore.getState().activeTabId;
    const cmdItems: PaletteItem[] = [
      cmd('new', 'New Request', mod('T'), () => useTabStore.getState().newTab()),
      cmd('send', 'Send Request', mod('↵'), sendOrCancelActive),
      cmd('save', 'Save Request', mod('S'), () => void saveTab(activeTab())),
      cmd('sidebar', 'Toggle Sidebar', mod('B'), () => ui().toggleSidebar()),
      cmd('split', 'Toggle Split Direction', '', () => ui().toggleSplitDirection()),
      cmd('code', 'Generate Code Snippet', '', () => ui().openModal('code')),
      cmd('load', 'Load Test Current Request', '', () => ui().openModal('load')),
      cmd('import', 'Import cURL / Postman', '', () => ui().openModal('import')),
      cmd('envs', 'Manage Environments', '', () => ui().openModal('environments')),
      cmd('settings', 'Request Settings', '', () => ui().openModal('settings')),
      ...collections
        .filter((c) => c.parentId === null)
        .map((c) => cmd(`run:${c.id}`, `Run Collection → ${c.name}`, '', () => ui().openRunner(c.id))),
      cmd('env:none', 'Switch Environment → No Environment', '', () => void useEnvStore.getState().setActive(null)),
      ...environments
        .filter((e) => e.id !== GLOBAL_ENV_ID)
        .map((e) => cmd(`env:${e.id}`, `Switch Environment → ${e.name}`, '', () => void useEnvStore.getState().setActive(e.id))),
    ];

    if (!query.trim()) return [...reqItems.slice(0, 5), ...cmdItems];
    const rank = (list: PaletteItem[]) =>
      list
        .map((it) => ({ it, score: bestScore(it.search, query) }))
        .filter((x): x is { it: PaletteItem; score: number } => x.score !== null)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.it);
    return [...rank(reqItems).slice(0, 20), ...rank(cmdItems)];
  }, [requests, collections, environments, query, close]);

  useEffect(() => setSel(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      items[sel]?.run();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  let lastGroup = '';
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-overlay pt-[14vh]" onMouseDown={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[60vh] w-[560px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-menu"
      >
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border px-3.5">
          <Search size={14} strokeWidth={1.75} className="text-muted" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            placeholder="Search requests or run a command…"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none"
          />
          <span className="kbd">esc</span>
        </div>
        <div id="palette-list" ref={listRef} role="listbox" className="min-h-0 flex-1 overflow-auto p-1">
          {items.length === 0 && <div className="px-3 py-2.5 text-muted">No matches.</div>}
          {items.map((it, i) => {
            const header = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            return (
              <div key={it.key}>
                {header && <div className="label-caps px-2.5 pb-1 pt-2">{header}</div>}
                <div
                  role="option"
                  aria-selected={i === sel}
                  onMouseMove={() => i !== sel && setSel(i)}
                  onClick={it.run}
                  className={`flex h-8 cursor-pointer items-center rounded-sm px-2.5 ${i === sel ? 'bg-elevated' : ''}`}
                >
                  <span className={`w-9 shrink-0 font-mono text-[10px] font-semibold ${it.tagClass}`}>{it.tag}</span>
                  <span className="min-w-0 flex-1 truncate">{it.label}</span>
                  {it.hint && <span className="ml-3 shrink-0 truncate text-[11px] text-muted">{it.hint}</span>}
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex h-[30px] shrink-0 items-center gap-4 border-t border-border px-3.5 text-[11px] text-muted">
          <span>
            <span className="kbd">↑↓</span> navigate
          </span>
          <span>
            <span className="kbd">↵</span> open
          </span>
          <span>
            <span className="kbd">esc</span> close
          </span>
        </div>
      </div>
    </div>
  );
}
