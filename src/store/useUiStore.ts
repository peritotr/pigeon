import { create } from 'zustand';

export interface MenuItem {
  label?: string;
  onSelect?: () => void;
  danger?: boolean;
  separator?: boolean;
  shortcut?: string;
}

export interface Toast {
  id: number;
  message: string;
  kind: 'error' | 'info';
}

interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}

export type RenameTarget = { kind: 'collection' | 'request'; id: string } | null;
export type SplitDirection = 'row' | 'column';
export type ModalName = 'environments' | 'import' | 'settings' | 'palette' | 'code' | 'runner' | 'diff' | 'collectionAuth' | 'mock' | 'load';

interface UiState {
  sidebarOpen: boolean;
  splitDirection: SplitDirection;
  sidebarView: 'collections' | 'history';
  expandedIds: string[];
  search: string;
  renaming: RenameTarget;

  contextMenu: { x: number; y: number; items: MenuItem[] } | null;
  confirmRequest: ConfirmRequest | null;
  saveDialogTabId: string | null;
  modal: ModalName | null;
  /** Collection/folder the runner modal targets. */
  runnerTargetId: string | null;
  /** History entry picked with "Select for Compare", and the pair shown in the diff modal. */
  compareBaseId: string | null;
  diffPair: [string, string] | null;
  toasts: Toast[];

  toggleSidebar(): void;
  toggleSplitDirection(): void;
  setSidebarView(view: UiState['sidebarView']): void;
  setExpanded(ids: string[]): void;
  toggleExpanded(id: string, open?: boolean): void;
  setSearch(q: string): void;
  setRenaming(target: RenameTarget): void;

  openContextMenu(x: number, y: number, items: MenuItem[]): void;
  closeContextMenu(): void;
  confirm(opts: { title: string; message: string; confirmLabel?: string; danger?: boolean }): Promise<boolean>;
  resolveConfirm(ok: boolean): void;
  openSaveDialog(tabId: string): void;
  closeSaveDialog(): void;
  openModal(name: ModalName): void;
  closeModal(): void;
  openRunner(collectionId: string): void;
  /** Collection/folder auth editor (reuses runnerTargetId as the target). */
  openCollectionAuth(collectionId: string): void;
  /** Mock server for a collection/folder (reuses runnerTargetId as the target). */
  openMock(collectionId: string): void;
  setCompareBase(id: string | null): void;
  openDiff(leftId: string, rightId: string): void;
  toast(message: string, kind?: Toast['kind']): void;
  dismissToast(id: number): void;
}

let toastSeq = 0;

export const useUiStore = create<UiState>((set, get) => ({
  sidebarOpen: true,
  // Narrow windows start stacked (design: < 1100px).
  splitDirection: typeof window !== 'undefined' && window.innerWidth < 1100 ? 'column' : 'row',
  sidebarView: 'collections',
  expandedIds: [],
  search: '',
  renaming: null,
  contextMenu: null,
  confirmRequest: null,
  saveDialogTabId: null,
  modal: null,
  runnerTargetId: null,
  compareBaseId: null,
  diffPair: null,
  toasts: [],

  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  toggleSplitDirection: () => set((s) => ({ splitDirection: s.splitDirection === 'row' ? 'column' : 'row' })),
  setSidebarView: (sidebarView) => set({ sidebarView }),
  setExpanded: (expandedIds) => set({ expandedIds }),
  toggleExpanded: (id, open) =>
    set((s) => {
      const isOpen = s.expandedIds.includes(id);
      const next = open ?? !isOpen;
      if (next === isOpen) return s;
      return { expandedIds: next ? [...s.expandedIds, id] : s.expandedIds.filter((x) => x !== id) };
    }),
  setSearch: (search) => set({ search }),
  setRenaming: (renaming) => set({ renaming }),

  openContextMenu: (x, y, items) => set({ contextMenu: { x, y, items } }),
  closeContextMenu: () => set({ contextMenu: null }),
  confirm: ({ title, message, confirmLabel = 'Confirm', danger = false }) =>
    new Promise<boolean>((resolve) => {
      get().confirmRequest?.resolve(false);
      set({ confirmRequest: { title, message, confirmLabel, danger, resolve } });
    }),
  resolveConfirm: (ok) => {
    get().confirmRequest?.resolve(ok);
    set({ confirmRequest: null });
  },
  openSaveDialog: (saveDialogTabId) => set({ saveDialogTabId }),
  closeSaveDialog: () => set({ saveDialogTabId: null }),
  openModal: (modal) => set({ modal, contextMenu: null }),
  closeModal: () => set({ modal: null }),
  setCompareBase: (compareBaseId) => set({ compareBaseId }),
  openDiff: (a, b) => set({ modal: 'diff', diffPair: [a, b], compareBaseId: null, contextMenu: null }),
  openCollectionAuth: (runnerTargetId) => set({ modal: 'collectionAuth', runnerTargetId, contextMenu: null }),
  openRunner: (runnerTargetId) => set({ modal: 'runner', runnerTargetId, contextMenu: null }),
  openMock: (runnerTargetId) => set({ modal: 'mock', runnerTargetId, contextMenu: null }),
  toast: (message, kind = 'error') => {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, message, kind }] }));
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 6000 : 3000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
