import { GitBranch, MoreHorizontal } from 'lucide-react';
import { workspaceFolders } from '../../lib/platform';
import { reloadFromFolder, saveCollectionToFolder, unlinkFolder, useFolderLinkStore } from '../../store/folderSync';
import { useMemo, type DragEvent, type MouseEvent } from 'react';
import { create } from 'zustand';
import type { DropTarget } from '../../lib/treeMove';
import { buildTree, collectionIds, filterTree, type CollectionNode, type TreeNode } from '../../lib/tree';
import { useCollectionStore } from '../../store/useCollectionStore';
import { useActiveTab, useTabStore } from '../../store/useTabStore';
import { useUiStore, type MenuItem } from '../../store/useUiStore';
import {
  createCollection,
  copyAsCurl,
  createRequestIn,
  deleteCollectionWithConfirm,
  deleteRequestWithConfirm,
  duplicateCollection,
  duplicateRequest,
  exportCollectionToPostman,
  canDrop,
  dropItem,
  openSavedRequest,
  renameCollection,
  renameRequest,
  type DragItem,
} from '../../store/workspace';
import type { Collection, SavedRequest } from '../../types/workspace';
import { InlineRename } from '../common/InlineRename';
import { requestTag } from '../common/methodColors';

type Place = 'before' | 'after' | 'into';

/** Drag state shared by the tree rows (in-memory only). */
const useDrag = create<{ item: DragItem | null; hint: { id: string; place: Place } | null }>(() => ({ item: null, hint: null }));

function targetFor(row: DragItem, place: Place): DropTarget {
  if (row.kind === 'request') return { kind: place === 'after' ? 'after' : 'before', requestId: row.id };
  return place === 'into' ? { kind: 'into', collectionId: row.id } : { kind: place, collectionId: row.id };
}

/** HTML5 drag & drop handlers for a tree row. Groups accept before (top 25%), into (middle) and after (bottom 25%). */
function dndProps(row: DragItem, enabled: boolean) {
  const placeAt = (e: DragEvent<HTMLElement>): Place => {
    const rect = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - rect.top) / rect.height;
    if (row.kind === 'request') return y < 0.5 ? 'before' : 'after';
    return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'into';
  };
  return {
    draggable: enabled,
    onDragStart: (e: DragEvent<HTMLElement>) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', row.id);
      useDrag.setState({ item: row, hint: null });
    },
    onDragEnd: () => useDrag.setState({ item: null, hint: null }),
    onDragOver: (e: DragEvent<HTMLElement>) => {
      const item = useDrag.getState().item;
      if (!item) return;
      let place = placeAt(e);
      // A request dropped on a group goes inside it.
      if (item.kind === 'request' && row.kind === 'collection') place = 'into';
      if (!canDrop(item, targetFor(row, place))) {
        if (useDrag.getState().hint) useDrag.setState({ hint: null });
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const h = useDrag.getState().hint;
      if (h?.id !== row.id || h.place !== place) useDrag.setState({ hint: { id: row.id, place } });
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node) && useDrag.getState().hint?.id === row.id) useDrag.setState({ hint: null });
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      const { item, hint } = useDrag.getState();
      useDrag.setState({ item: null, hint: null });
      if (item && hint?.id === row.id) void dropItem(item, targetFor(row, hint.place));
    },
  };
}

function hintClass(id: string, hint: { id: string; place: Place } | null): string {
  if (hint?.id !== id) return '';
  if (hint.place === 'into') return 'bg-accent/15 shadow-[inset_0_0_0_1px_var(--color-accent)]';
  return hint.place === 'before' ? 'shadow-[inset_0_2px_0_var(--color-accent)]' : 'shadow-[inset_0_-2px_0_var(--color-accent)]';
}

/** Indentation (design): collection 10px, folder 22px, request under a folder 36px. */
const groupPad = (depth: number) => 10 + depth * 12;
const requestPad = (depth: number) => 12 + depth * 12;

function countRequests(node: CollectionNode): number {
  return node.children.reduce((n, c) => n + (c.type === 'request' ? 1 : countRequests(c)), 0);
}

export function CollectionTree() {
  const collections = useCollectionStore((s) => s.collections);
  const requests = useCollectionStore((s) => s.requests);
  const search = useUiStore((s) => s.search);
  const expandedIds = useUiStore((s) => s.expandedIds);

  const tree = useMemo(() => buildTree(collections, requests), [collections, requests]);
  const visible = useMemo(() => filterTree(tree, search), [tree, search]);
  // While filtering, every matching branch is shown expanded.
  const expanded = useMemo(
    () => new Set(search.trim() ? collectionIds(visible) : expandedIds),
    [search, visible, expandedIds],
  );

  if (collections.length === 0) {
    return (
      <div className="flex flex-col items-start gap-2 px-3 py-2">
        <span className="font-medium text-secondary">No collections yet</span>
        <span className="text-muted">Save a request or create a collection to organise your work.</span>
        <button
          type="button"
          onClick={() => void createCollection(null)}
          className="mt-1 h-7 rounded-md border border-border px-2.5 font-medium text-fg hover:bg-elevated"
        >
          New Collection
        </button>
      </div>
    );
  }
  if (visible.length === 0) {
    return <div className="px-3 py-2 text-muted">No requests match this filter.</div>;
  }

  return (
    <ul role="tree" aria-label="Collections">
      {visible.map((node) => (
        <TreeItem key={node.collection.id} node={node} expanded={expanded} />
      ))}
    </ul>
  );
}

function TreeItem({ node, expanded }: { node: TreeNode; expanded: Set<string> }) {
  return node.type === 'collection' ? (
    <GroupRow node={node} expanded={expanded} />
  ) : (
    <RequestRow request={node.request} depth={node.depth} />
  );
}

/** Top-level collections can be kept in a Git folder (desktop). */
function folderMenu(c: Collection): MenuItem[] {
  if (c.parentId || !workspaceFolders.supported) return [];
  const linked = useFolderLinkStore.getState().links[c.id];
  return linked
    ? [
        { separator: true },
        { label: 'Reload from Folder', onSelect: () => void reloadFromFolder(c.id) },
        { label: 'Stop Syncing Folder', onSelect: () => void unlinkFolder(c.id) },
      ]
    : [{ label: 'Save to Folder (Git)…', onSelect: () => void saveCollectionToFolder(c.id) }];
}

function collectionMenu(c: Collection): MenuItem[] {
  const ui = useUiStore.getState();
  return [
    { label: c.parentId ? 'Run Folder' : 'Run Collection', onSelect: () => ui.openRunner(c.id) },
    { label: 'Mock Server…', onSelect: () => ui.openMock(c.id) },
    { separator: true },
    { label: 'New Request', onSelect: () => void createRequestIn(c.id) },
    { label: 'New Folder', onSelect: () => void createCollection(c.id) },
    { separator: true },
    { label: 'Rename', shortcut: 'F2', onSelect: () => ui.setRenaming({ kind: 'collection', id: c.id }) },
    { label: 'Edit Auth…', onSelect: () => ui.openCollectionAuth(c.id) },
    { label: 'Duplicate', onSelect: () => void duplicateCollection(c.id) },
    { label: 'Export as Postman v2.1…', onSelect: () => void exportCollectionToPostman(c.id) },
    ...folderMenu(c),
    { separator: true },
    { label: 'Delete', danger: true, onSelect: () => void deleteCollectionWithConfirm(c.id) },
  ];
}

function requestMenu(r: SavedRequest): MenuItem[] {
  const ui = useUiStore.getState();
  return [
    { label: 'Open', onSelect: () => openSavedRequest(r) },
    { label: 'Rename', shortcut: 'F2', onSelect: () => ui.setRenaming({ kind: 'request', id: r.id }) },
    { label: 'Duplicate', onSelect: () => void duplicateRequest(r.id) },
    {
      label: 'Copy as cURL',
      onSelect: () => {
        openSavedRequest(r);
        void copyAsCurl(useTabStore.getState().activeTabId);
      },
    },
    { separator: true },
    { label: 'Delete', danger: true, onSelect: () => void deleteRequestWithConfirm(r.id) },
  ];
}

function openMenuAt(e: MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  useUiStore.getState().openContextMenu(e.clientX, e.clientY, items);
}

const ROW =
  'group flex h-[26px] cursor-pointer select-none items-center gap-1.5 pr-1.5 hover:bg-elevated hover:text-fg focus-visible:bg-elevated focus-visible:outline-none';

function MoreButton({ onClick }: { onClick(e: MouseEvent): void }) {
  return (
    <button
      type="button"
      aria-label="More actions"
      onClick={onClick}
      className="hidden size-[18px] shrink-0 items-center justify-center rounded-sm text-secondary hover:bg-border hover:text-fg group-hover:flex"
    >
      <MoreHorizontal size={13} />
    </button>
  );
}

function FolderBadge({ collectionId }: { collectionId: string }) {
  const path = useFolderLinkStore((s) => s.links[collectionId]);
  const problems = useFolderLinkStore((s) => s.problems[collectionId]?.length ?? 0);
  if (!path) return null;
  return (
    <span
      title={problems ? `Synced with ${path} — ${problems} file(s) could not be read` : `Synced with ${path}`}
      aria-label={`Synced with folder ${path}`}
      className={`shrink-0 ${problems ? 'text-warning' : 'text-muted'}`}
    >
      <GitBranch size={12} strokeWidth={1.75} />
    </span>
  );
}

function GroupRow({ node, expanded }: { node: CollectionNode; expanded: Set<string> }) {
  const c = node.collection;
  const open = expanded.has(c.id);
  const toggle = useUiStore((s) => s.toggleExpanded);
  const renaming = useUiStore((s) => s.renaming?.kind === 'collection' && s.renaming.id === c.id);
  const setRenaming = useUiStore((s) => s.setRenaming);
  const hint = useDrag((s) => (s.hint?.id === c.id ? s.hint : null));
  const count = countRequests(node);

  return (
    <li role="treeitem" aria-expanded={open} aria-selected={false}>
      <div
        tabIndex={0}
        className={`${ROW} text-fg ${hintClass(c.id, hint)}`}
        style={{ paddingLeft: groupPad(node.depth) }}
        {...dndProps({ kind: 'collection', id: c.id }, !renaming)}
        onClick={() => toggle(c.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle(c.id);
          }
          if (e.key === 'F2') setRenaming({ kind: 'collection', id: c.id });
        }}
        onContextMenu={(e) => openMenuAt(e, collectionMenu(c))}
      >
        <span className="w-2 shrink-0 text-[9px] text-muted">{open ? '▾' : '▸'}</span>
        {renaming ? (
          <InlineRename
            initial={c.name}
            onCommit={(v) => {
              setRenaming(null);
              void renameCollection(c.id, v);
            }}
            onCancel={() => setRenaming(null)}
          />
        ) : (
          <span className={`min-w-0 flex-1 truncate ${c.parentId ? 'font-medium' : 'font-semibold'}`}>{c.name}</span>
        )}
        {!renaming && <FolderBadge collectionId={c.id} />}
        {!renaming && (
          <>
            <span className="font-mono text-[10px] text-muted group-hover:hidden">{count}</span>
            <MoreButton onClick={(e) => openMenuAt(e, collectionMenu(c))} />
          </>
        )}
      </div>
      {open && (
        <ul role="group">
          {node.children.length === 0 ? (
            <li className="flex h-[26px] items-center text-muted" style={{ paddingLeft: requestPad(node.depth + 1) }}>
              Empty
            </li>
          ) : (
            node.children.map((child) => (
              <TreeItem
                key={child.type === 'collection' ? child.collection.id : child.request.id}
                node={child}
                expanded={expanded}
              />
            ))
          )}
        </ul>
      )}
    </li>
  );
}

function RequestRow({ request: r, depth }: { request: SavedRequest; depth: number }) {
  const active = useActiveTab();
  const isActive = active.savedRequestId === r.id;
  const renaming = useUiStore((s) => s.renaming?.kind === 'request' && s.renaming.id === r.id);
  const setRenaming = useUiStore((s) => s.setRenaming);
  const hint = useDrag((s) => (s.hint?.id === r.id ? s.hint : null));

  return (
    <li role="treeitem" aria-selected={isActive}>
      <div
        tabIndex={0}
        title={r.request.url}
        className={`${ROW} ${isActive ? 'bg-elevated text-fg' : 'text-secondary'} ${hintClass(r.id, hint)}`}
        style={{ paddingLeft: requestPad(depth) }}
        {...dndProps({ kind: 'request', id: r.id }, !renaming)}
        onClick={() => openSavedRequest(r)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') openSavedRequest(r);
          if (e.key === 'F2') setRenaming({ kind: 'request', id: r.id });
        }}
        onContextMenu={(e) => openMenuAt(e, requestMenu(r))}
      >
        <span className={`w-8 shrink-0 font-mono text-[10px] font-semibold ${requestTag(r.request).cls}`}>{requestTag(r.request).label}</span>
        {renaming ? (
          <InlineRename
            initial={r.name}
            onCommit={(v) => {
              setRenaming(null);
              void renameRequest(r.id, v);
            }}
            onCancel={() => setRenaming(null)}
          />
        ) : (
          <span className="min-w-0 flex-1 truncate">{r.name}</span>
        )}
        {!renaming && <MoreButton onClick={(e) => openMenuAt(e, requestMenu(r))} />}
      </div>
    </li>
  );
}
