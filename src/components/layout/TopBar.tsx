import { ChevronDown, PanelLeft, Plus, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { useDismiss } from '../../hooks/useDismiss';
import { MENU_ITEM, MENU_PANEL } from '../common/menuStyles';
import { isTauri, platformName } from '../../lib/platform';
import { DEFAULT_REQUEST_NAME, nameFromUrl } from '../../lib/requestModel';
import { isTabDirty, useTabStore, type Tab } from '../../store/useTabStore';
import { useUiStore } from '../../store/useUiStore';
import { closeOtherTabsWithConfirm, closeTabWithConfirm, copyAsCurl, saveTab } from '../../store/workspace';
import { requestTag } from '../common/methodColors';
import { isMac } from '../common/shortcuts';
import { IconButton, mod } from '../common/ui';
import { EnvironmentMenu } from './EnvironmentMenu';
import { useMockStore } from '../../store/useMockStore';

/** Native macOS traffic lights sit over the top-left corner when the title bar is overlaid. */
const reserveTrafficLights = isTauri() && isMac;

export function TopBar() {
  const tabs = useTabStore((s) => s.tabs);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const newTab = useTabStore((s) => s.newTab);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const web = platformName === 'web';

  return (
    <header data-tauri-drag-region className="flex h-10 shrink-0 select-none items-stretch border-b border-border bg-surface">
      <div
        data-tauri-drag-region
        className={`flex shrink-0 items-center gap-2 border-r border-border pr-2 ${reserveTrafficLights ? 'pl-[88px]' : 'pl-3'}`}
      >
        <Logo />
        <IconButton title={`Toggle sidebar (${mod('B')})`} aria-label="Toggle sidebar" onClick={toggleSidebar}>
          <PanelLeft size={14} strokeWidth={1.5} />
        </IconButton>
      </div>

      <TabStrip tabs={tabs} activeTabId={activeTabId} />
      <div className="flex shrink-0 items-stretch">
        <TabOverflowMenu tabs={tabs} activeTabId={activeTabId} />
        <button
          type="button"
          title={`New request (${mod('T')})`}
          aria-label="New request"
          onClick={() => newTab()}
          className="flex w-9 shrink-0 items-center justify-center text-secondary hover:bg-elevated hover:text-fg"
        >
          <Plus size={15} strokeWidth={1.5} />
        </button>
      </div>
      <div data-tauri-drag-region className="min-w-4 flex-1" />

      <div data-tauri-drag-region className="flex shrink-0 items-center gap-2 px-2.5">
        <button
          type="button"
          onClick={() => useUiStore.getState().openModal('palette')}
          className="flex h-[26px] w-[196px] items-center gap-1.5 rounded-md border border-border bg-elevated pl-2 pr-[5px] text-[12px] text-muted hover:border-border-hover hover:text-secondary"
        >
          <Search size={12} strokeWidth={1.75} className="shrink-0" />
          <span className="flex-1 text-left">Search or jump to…</span>
          <span className="kbd">{mod('K')}</span>
        </button>
        <EnvironmentMenu />
        <MockIndicator />
        <div
          title={web ? 'Requests are routed through /api/proxy' : 'Requests are sent natively via Tauri (no CORS)'}
          className="flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-md border border-border px-2 text-[11px] font-medium text-secondary"
        >
          <span className={`size-1.5 bg-secondary ${web ? 'rounded-full' : 'rounded-[1px]'}`} />
          <span>{web ? 'Web Proxy' : 'Desktop'}</span>
        </div>
      </div>
    </header>
  );
}

function tabLabel(tab: Tab): string {
  return !tab.savedRequestId && tab.name === DEFAULT_REQUEST_NAME ? nameFromUrl(tab.request.url) : tab.name;
}

/** Horizontally scrolling tab strip (scrollbar hidden); the active tab is kept in view. */
function TabStrip({ tabs, activeTabId }: { tabs: Tab[]; activeTabId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId, tabs.length]);
  return (
    <div
      ref={ref}
      role="tablist"
      onWheel={(e) => {
        if (ref.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) ref.current.scrollLeft += e.deltaY;
      }}
      className="flex min-w-0 shrink items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {tabs.map((t) => (
        <TabItem key={t.id} tab={t} active={t.id === activeTabId} />
      ))}
    </div>
  );
}

/** "All tabs" menu; only shown when there are more tabs than fit comfortably. */
function TabOverflowMenu({ tabs, activeTabId }: { tabs: Tab[]; activeTabId: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  const setActive = useTabStore((s) => s.setActive);
  if (tabs.length < 2) return null;
  return (
    <div ref={ref} className="relative flex">
      <button
        type="button"
        title="All tabs"
        aria-label="All tabs"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-7 items-center justify-center text-secondary hover:bg-elevated hover:text-fg"
      >
        <ChevronDown size={13} />
      </button>
      {open && (
        <div role="menu" className={`absolute left-0 top-[calc(100%+4px)] z-50 max-h-[60vh] w-72 overflow-auto ${MENU_PANEL}`}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setActive(t.id);
                close();
              }}
              className={`${MENU_ITEM} gap-2 ${t.id === activeTabId ? 'bg-elevated text-fg' : 'text-secondary'}`}
            >
              <span className={`w-9 shrink-0 font-mono text-[10px] font-semibold ${requestTag(t.request).cls}`}>{requestTag(t.request).label}</span>
              <span className="min-w-0 flex-1 truncate">{tabLabel(t)}</span>
              {isTabDirty(t) && <span className="size-1.5 shrink-0 rounded-full bg-fg" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

let draggingTabId: string | null = null;

function Logo() {
  return (
    <div className="flex size-5 flex-col justify-center gap-[3px] rounded-[5px] bg-accent px-1" aria-hidden>
      <div className="h-0.5 w-[9px] rounded-[1px] bg-white" />
      <div className="h-0.5 w-[9px] self-end rounded-[1px] bg-white/70" />
    </div>
  );
}

function TabItem({ tab, active }: { tab: Tab; active: boolean }) {
  const setActive = useTabStore((s) => s.setActive);
  const duplicateTab = useTabStore((s) => s.duplicateTab);
  const dirty = isTabDirty(tab);
  // Unsaved tabs without a custom name are labelled by their URL path.
  const label = tabLabel(tab);
  const moveTab = useTabStore((s) => s.moveTab);
  const [dropSide, setDropSide] = useState<'before' | 'after' | null>(null);
  const sideOf = (e: DragEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX - r.left < r.width / 2 ? 'before' : 'after';
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    useUiStore.getState().openContextMenu(e.clientX, e.clientY, [
      { label: 'Save', shortcut: mod('S'), onSelect: () => void saveTab(tab.id) },
      { label: 'Duplicate', onSelect: () => duplicateTab(tab.id) },
      { label: 'Copy as cURL', onSelect: () => void copyAsCurl(tab.id) },
      {
        label: 'Load Test…',
        onSelect: () => {
          useTabStore.getState().setActive(tab.id);
          useUiStore.getState().openModal('load');
        },
      },
      { separator: true },
      { label: 'Close', shortcut: mod('W'), onSelect: () => void closeTabWithConfirm(tab.id) },
      { label: 'Close Others', onSelect: () => void closeOtherTabsWithConfirm(tab.id) },
    ]);
  };

  return (
    <div
      role="tab"
      aria-selected={active}
      title={tab.request.url || label}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          void closeTabWithConfirm(tab.id);
        } else if (e.button === 0) setActive(tab.id);
      }}
      onContextMenu={onContextMenu}
      draggable
      onDragStart={(e) => {
        draggingTabId = tab.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', tab.id);
      }}
      onDragEnd={() => {
        draggingTabId = null;
        setDropSide(null);
      }}
      onDragOver={(e) => {
        if (!draggingTabId || draggingTabId === tab.id) return;
        e.preventDefault();
        setDropSide(sideOf(e));
      }}
      onDragLeave={() => setDropSide(null)}
      onDrop={(e) => {
        e.preventDefault();
        if (draggingTabId && draggingTabId !== tab.id) moveTab(draggingTabId, tab.id, sideOf(e));
        draggingTabId = null;
        setDropSide(null);
      }}
      className={`flex min-w-[92px] shrink basis-[188px] cursor-pointer items-center gap-[7px] border-r border-border pl-3 pr-1.5 ${
        active ? 'bg-elevated text-fg shadow-[inset_0_1px_0_var(--color-accent)]' : 'text-secondary hover:text-fg'
      } ${dropSide === 'before' ? '!shadow-[inset_2px_0_0_var(--color-accent)]' : dropSide === 'after' ? '!shadow-[inset_-2px_0_0_var(--color-accent)]' : ''}`}
    >
      <span className={`shrink-0 font-mono text-[10px] font-semibold ${requestTag(tab.request).cls}`}>{requestTag(tab.request).label}</span>
      <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
      {dirty && <span title="Unsaved changes" className="size-1.5 shrink-0 rounded-full bg-fg" />}
      <button
        type="button"
        title="Close tab"
        aria-label="Close tab"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => void closeTabWithConfirm(tab.id)}
        className="flex size-[18px] shrink-0 items-center justify-center rounded-sm text-muted hover:bg-border hover:text-fg"
      >
        <X size={12} strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** Shown while the desktop mock server runs; opens its window. */
function MockIndicator() {
  const port = useMockStore((s) => s.port);
  const rootId = useMockStore((s) => s.rootId);
  if (port === null || !rootId) return null;
  return (
    <button
      type="button"
      title="Mock server running — click to manage"
      onClick={() => useUiStore.getState().openMock(rootId)}
      className="flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-md border border-border px-2 font-mono text-[11px] font-medium text-success hover:bg-elevated"
    >
      <span className="size-1.5 rounded-full bg-success" />
      Mock :{port}
    </button>
  );
}

