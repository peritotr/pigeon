import { workspaceFolders } from '../../lib/platform';
import { openWorkspaceFolder } from '../../store/folderSync';
import { FolderGit2, FolderPlus, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useUiStore } from '../../store/useUiStore';
import { clearHistoryWithConfirm, createCollection } from '../../store/workspace';
import { CollectionTree } from '../sidebar/CollectionTree';
import { HistoryList } from '../sidebar/HistoryList';
import { HISTORY_FILTER_HELP, HistoryFilterBar } from '../sidebar/HistoryFilterBar';
import { IconButton, Segmented } from '../common/ui';

export function Sidebar() {
  const view = useUiStore((s) => s.sidebarView);
  const setView = useUiStore((s) => s.setSidebarView);
  const search = useUiStore((s) => s.search);
  const setSearch = useUiStore((s) => s.setSearch);
  const openModal = useUiStore((s) => s.openModal);
  const historyCount = useCollectionStore((s) => s.history.length);

  return (
    <aside className="flex w-[260px] shrink-0 flex-col border-r border-border bg-surface">
      <div className="flex flex-col gap-2 border-b border-border p-2">
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: 'collections', label: 'Collections' },
            { value: 'history', label: 'History' },
          ]}
          itemClassName="h-[22px] flex-1 !text-[12px]"
        />
        <label className="flex h-7 items-center gap-1.5 rounded-md border border-border bg-elevated px-2 text-muted focus-within:border-accent">
          <Search size={12} strokeWidth={1.75} className="shrink-0" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setSearch('')}
            placeholder={view === 'collections' ? 'Filter requests' : 'Filter history  (status:4xx, method:post…)'}
            title={view === 'history' ? HISTORY_FILTER_HELP : undefined}
            spellCheck={false}
            aria-label="Filter"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-fg outline-none"
          />
        </label>
        {view === 'history' && <HistoryFilterBar />}
      </div>

      <div className="min-h-0 flex-1 overflow-auto py-1">{view === 'collections' ? <CollectionTree /> : <HistoryList />}</div>

      <div className="flex h-9 shrink-0 items-center gap-1 border-t border-border px-1.5">
        <button
          type="button"
          onClick={() => openModal('import')}
          className="flex h-[26px] flex-1 items-center gap-1.5 whitespace-nowrap rounded-sm px-1.5 text-[12px] font-medium text-secondary hover:bg-elevated hover:text-fg"
        >
          <span className="font-mono text-[13px]">↓</span>
          <span>Import</span>
          <span className="font-normal text-muted">cURL / Postman</span>
        </button>
        {view === 'collections' ? (
          <>
            {workspaceFolders.supported && (
              <IconButton title="Open workspace folder (Git)" aria-label="Open workspace folder" onClick={() => void openWorkspaceFolder()}>
                <FolderGit2 size={14} strokeWidth={1.5} />
              </IconButton>
            )}
            <IconButton title="New collection" aria-label="New collection" onClick={() => void createCollection(null)}>
              <FolderPlus size={14} strokeWidth={1.5} />
            </IconButton>
          </>
        ) : (
          <IconButton
            title="Clear history"
            aria-label="Clear history"
            disabled={historyCount === 0}
            onClick={() => void clearHistoryWithConfirm()}
            className="disabled:opacity-45"
          >
            <Trash2 size={14} strokeWidth={1.5} />
          </IconButton>
        )}
        <IconButton title="Settings" aria-label="Settings" onClick={() => openModal('settings')}>
          <SlidersHorizontal size={14} strokeWidth={1.5} />
        </IconButton>
      </div>
    </aside>
  );
}
