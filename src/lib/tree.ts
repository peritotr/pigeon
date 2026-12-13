import type { Collection, SavedRequest } from '../types/workspace';

export interface CollectionNode {
  type: 'collection';
  collection: Collection;
  depth: number;
  children: TreeNode[];
}

export interface RequestNode {
  type: 'request';
  request: SavedRequest;
  depth: number;
}

export type TreeNode = CollectionNode | RequestNode;

const order = <T extends { sortOrder: number; createdAt: number }>(a: T, b: T) =>
  a.sortOrder - b.sortOrder || a.createdAt - b.createdAt;

/** Builds the nested tree. Folders come before requests at each level. Orphans are dropped. */
export function buildTree(collections: Collection[], requests: SavedRequest[]): CollectionNode[] {
  const childCollections = new Map<string | null, Collection[]>();
  for (const c of collections) {
    const list = childCollections.get(c.parentId) ?? [];
    list.push(c);
    childCollections.set(c.parentId, list);
  }
  const requestsBy = new Map<string, SavedRequest[]>();
  for (const r of requests) {
    const list = requestsBy.get(r.collectionId) ?? [];
    list.push(r);
    requestsBy.set(r.collectionId, list);
  }
  const visited = new Set<string>();
  const build = (c: Collection, depth: number): CollectionNode => {
    visited.add(c.id);
    const folders = (childCollections.get(c.id) ?? [])
      .filter((f) => !visited.has(f.id))
      .sort(order)
      .map((f) => build(f, depth + 1));
    const reqs: RequestNode[] = (requestsBy.get(c.id) ?? [])
      .sort(order)
      .map((r) => ({ type: 'request', request: r, depth: depth + 1 }));
    return { type: 'collection', collection: c, depth, children: [...folders, ...reqs] };
  };
  return (childCollections.get(null) ?? []).sort(order).map((c) => build(c, 0));
}

function matches(text: string, q: string): boolean {
  return text.toLocaleLowerCase('tr').includes(q);
}

/**
 * Keeps nodes that match `query` plus their ancestors. A matching folder keeps its whole subtree.
 * Requests match by name, URL or method.
 */
export function filterTree(nodes: CollectionNode[], query: string): CollectionNode[] {
  const q = query.trim().toLocaleLowerCase('tr');
  if (!q) return nodes;
  const visit = (node: TreeNode): TreeNode | null => {
    if (node.type === 'request') {
      const r = node.request;
      return matches(r.name, q) || matches(r.request.url, q) || matches(r.request.method, q) ? node : null;
    }
    if (matches(node.collection.name, q)) return node;
    const children = node.children.map(visit).filter((n): n is TreeNode => n !== null);
    return children.length ? { ...node, children } : null;
  };
  return nodes.map(visit).filter((n): n is CollectionNode => n !== null);
}

/** Ids of every collection node in the (filtered) tree — used to auto-expand search results. */
export function collectionIds(nodes: TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (n: TreeNode) => {
    if (n.type === 'collection') {
      out.push(n.collection.id);
      n.children.forEach(walk);
    }
  };
  nodes.forEach(walk);
  return out;
}

/** `id` and all nested folder ids. */
export function descendantIds(collections: Collection[], id: string): string[] {
  const ids = [id];
  for (let i = 0; i < ids.length; i++) {
    for (const c of collections) if (c.parentId === ids[i] && !ids.includes(c.id)) ids.push(c.id);
  }
  return ids;
}

/** Path from the root collection down to `id` (inclusive). */
export function ancestorIds(collections: Collection[], id: string): string[] {
  const byId = new Map(collections.map((c) => [c.id, c]));
  const path: string[] = [];
  let current = byId.get(id);
  while (current && !path.includes(current.id)) {
    path.unshift(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

/** Flat list for pickers, e.g. "Collection / Folder". */
export function collectionOptions(nodes: CollectionNode[]): Array<{ id: string; label: string; depth: number }> {
  const out: Array<{ id: string; label: string; depth: number }> = [];
  const walk = (n: CollectionNode, prefix: string) => {
    const label = prefix ? `${prefix} / ${n.collection.name}` : n.collection.name;
    out.push({ id: n.collection.id, label, depth: n.depth });
    n.children.forEach((c) => c.type === 'collection' && walk(c, label));
  };
  nodes.forEach((n) => walk(n, ''));
  return out;
}

/** Deep copy of a collection subtree with fresh ids, ready to be saved. */
export function duplicateSubtree(
  collections: Collection[],
  requests: SavedRequest[],
  rootId: string,
  makeId: () => string,
  now: number,
  copySuffix = ' Copy',
): { collections: Collection[]; requests: SavedRequest[] } {
  const ids = descendantIds(collections, rootId);
  const idMap = new Map(ids.map((id) => [id, makeId()]));
  const outCollections: Collection[] = [];
  // Parents first so foreign keys are satisfied when saving in order.
  for (const id of ids) {
    const c = collections.find((x) => x.id === id);
    if (!c) continue;
    outCollections.push({
      ...c,
      id: idMap.get(id) as string,
      parentId: id === rootId ? c.parentId : (idMap.get(c.parentId as string) ?? c.parentId),
      name: id === rootId ? `${c.name}${copySuffix}` : c.name,
      sortOrder: id === rootId ? now : c.sortOrder,
      createdAt: now,
      updatedAt: now,
    });
  }
  const outRequests = requests
    .filter((r) => idMap.has(r.collectionId))
    .map((r) => ({ ...r, id: makeId(), collectionId: idMap.get(r.collectionId) as string, createdAt: now, updatedAt: now }));
  return { collections: outCollections, requests: outRequests };
}
