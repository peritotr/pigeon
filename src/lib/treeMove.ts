import type { Collection, SavedRequest } from '../types/workspace';
import { descendantIds } from './tree';

export type DropTarget =
  | { kind: 'into'; collectionId: string }
  | { kind: 'before' | 'after'; collectionId: string }
  | { kind: 'before' | 'after'; requestId: string };

const STEP = 1024;
const order = <T extends { sortOrder: number; createdAt: number }>(a: T, b: T) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt;

/** Re-numbers `list` (already in final order) with integer gaps; returns only changed items. */
function renumber<T extends { sortOrder: number }>(list: T[], changedIds: Set<unknown>, idOf: (t: T) => unknown): T[] {
  const out: T[] = [];
  list.forEach((item, i) => {
    const sortOrder = (i + 1) * STEP;
    if (item.sortOrder !== sortOrder || changedIds.has(idOf(item))) out.push({ ...item, sortOrder });
  });
  return out;
}

/** Moves a saved request. Returns the requests whose collection or order changed (empty = no-op). */
export function moveRequest(collections: Collection[], requests: SavedRequest[], dragId: string, target: DropTarget): SavedRequest[] {
  const dragged = requests.find((r) => r.id === dragId);
  if (!dragged) return [];
  let parentId: string;
  let anchor: SavedRequest | undefined;
  if ('requestId' in target) {
    if (target.requestId === dragId) return [];
    anchor = requests.find((r) => r.id === target.requestId);
    if (!anchor) return [];
    parentId = anchor.collectionId;
  } else if (target.kind === 'into') {
    parentId = target.collectionId;
  } else {
    return []; // requests can't sit beside collections at the root
  }
  if (!collections.some((c) => c.id === parentId)) return [];

  const siblings = requests.filter((r) => r.collectionId === parentId && r.id !== dragId).sort(order);
  const moved = { ...dragged, collectionId: parentId };
  let idx = siblings.length;
  if (anchor) idx = siblings.findIndex((r) => r.id === anchor.id) + (target.kind === 'after' ? 1 : 0);
  siblings.splice(idx, 0, moved);
  const changed = new Set(dragged.collectionId !== parentId ? [dragId] : []);
  return renumber(siblings, changed, (r) => r.id).map((r) => (r.id === dragId ? { ...r, collectionId: parentId } : r));
}

/** Moves a collection/folder. Returns changed collections, or [] when the move is invalid (into itself / a descendant). */
export function moveCollection(collections: Collection[], dragId: string, target: Exclude<DropTarget, { requestId: string }>): Collection[] {
  const dragged = collections.find((c) => c.id === dragId);
  if (!dragged || target.collectionId === dragId) return [];
  const forbidden = new Set(descendantIds(collections, dragId));
  const anchor = collections.find((c) => c.id === target.collectionId);
  if (!anchor) return [];

  const parentId = target.kind === 'into' ? anchor.id : anchor.parentId;
  if (parentId !== null && forbidden.has(parentId)) return [];

  const siblings = collections.filter((c) => c.parentId === parentId && c.id !== dragId).sort(order);
  const moved = { ...dragged, parentId };
  let idx = siblings.length;
  if (target.kind !== 'into') idx = siblings.findIndex((c) => c.id === anchor.id) + (target.kind === 'after' ? 1 : 0);
  siblings.splice(idx, 0, moved);
  const changed = new Set(dragged.parentId !== parentId ? [dragId] : []);
  return renumber(siblings, changed, (c) => c.id).map((c) => (c.id === dragId ? { ...c, parentId } : c));
}

/** Reorders a list by moving `dragId` before/after `targetId`. */
export function reorder<T extends { id: string }>(list: T[], dragId: string, targetId: string, place: 'before' | 'after'): T[] {
  if (dragId === targetId) return list;
  const item = list.find((x) => x.id === dragId);
  if (!item) return list;
  const rest = list.filter((x) => x.id !== dragId);
  const idx = rest.findIndex((x) => x.id === targetId);
  if (idx < 0) return list;
  rest.splice(place === 'after' ? idx + 1 : idx, 0, item);
  return rest;
}
