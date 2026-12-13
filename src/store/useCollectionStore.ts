import { create } from 'zustand';
import { storage } from '../lib/platform';
import { newId } from '../lib/ids';
import { toStoredRequest } from '../lib/requestModel';
import { descendantIds, duplicateSubtree } from '../lib/tree';
import { HISTORY_LIMIT, STORED_BODY_LIMIT, type Collection, type HistoryEntry, type RequestDefinition, type SavedRequest, type StoredResponse } from '../types/workspace';
import type { HttpResponsePayload } from '../types/http';

interface CollectionState {
  collections: Collection[];
  requests: SavedRequest[];
  history: HistoryEntry[];

  load(): Promise<void>;

  createCollection(parentId: string | null, name: string): Promise<Collection>;
  renameCollection(id: string, name: string): Promise<void>;
  setCollectionAuth(id: string, auth: Collection['auth']): Promise<void>;
  /** Returns ids of the saved requests that were deleted with it. */
  deleteCollection(id: string): Promise<string[]>;
  duplicateCollection(id: string): Promise<Collection | null>;

  createRequest(collectionId: string, name: string, request: RequestDefinition): Promise<SavedRequest>;
  updateRequest(id: string, request: RequestDefinition): Promise<SavedRequest | null>;
  renameRequest(id: string, name: string): Promise<void>;
  duplicateRequest(id: string): Promise<SavedRequest | null>;
  deleteRequest(id: string): Promise<void>;

  /** Persists moved/reordered items (drag & drop). */
  applyMoves(collections: Collection[], requests: SavedRequest[]): Promise<void>;
  /** Bulk insert (import). Collections must be ordered parents-first. */
  importTree(collections: Collection[], requests: SavedRequest[]): Promise<void>;
  /** Makes the subtree under `rootId` exactly `collections` + `requests` (workspace folder reload). */
  replaceSubtree(rootId: string, collections: Collection[], requests: SavedRequest[]): Promise<void>;

  addHistory(entry: Omit<HistoryEntry, 'id' | 'createdAt' | 'response'> & { response?: HttpResponsePayload | null }): Promise<void>;
  deleteHistory(id: string): Promise<void>;
  clearHistory(): Promise<void>;
}

export function toStoredResponse(r: HttpResponsePayload): StoredResponse {
  const truncated = r.body.length > STORED_BODY_LIMIT;
  return { ...r, body: truncated ? r.body.slice(0, STORED_BODY_LIMIT) : r.body, truncated };
}

/** Storage first, then state: the UI never shows data that failed to persist. */
export const useCollectionStore = create<CollectionState>((set, get) => ({
  collections: [],
  requests: [],
  history: [],

  async load() {
    const [collections, requests, history] = await Promise.all([
      storage.listCollections(),
      storage.listRequests(),
      storage.listHistory(HISTORY_LIMIT),
    ]);
    set({ collections, requests, history });
  },

  async createCollection(parentId, name) {
    const now = Date.now();
    const c: Collection = { id: newId(), parentId, name, sortOrder: now, createdAt: now, updatedAt: now };
    await storage.saveCollection(c);
    set((s) => ({ collections: [...s.collections, c] }));
    return c;
  },

  async renameCollection(id, name) {
    const c = get().collections.find((x) => x.id === id);
    if (!c || c.name === name) return;
    const next = { ...c, name, updatedAt: Date.now() };
    await storage.saveCollection(next);
    set((s) => ({ collections: s.collections.map((x) => (x.id === id ? next : x)) }));
  },

  async setCollectionAuth(id, auth) {
    const c = get().collections.find((x) => x.id === id);
    if (!c) return;
    const next = { ...c, auth, updatedAt: Date.now() };
    await storage.saveCollection(next);
    set((s) => ({ collections: s.collections.map((x) => (x.id === id ? next : x)) }));
  },

  async deleteCollection(id) {
    const ids = descendantIds(get().collections, id);
    const removedRequests = get().requests.filter((r) => ids.includes(r.collectionId)).map((r) => r.id);
    await storage.deleteCollection(id);
    set((s) => ({
      collections: s.collections.filter((c) => !ids.includes(c.id)),
      requests: s.requests.filter((r) => !ids.includes(r.collectionId)),
    }));
    return removedRequests;
  },

  async duplicateCollection(id) {
    const { collections, requests } = get();
    if (!collections.some((c) => c.id === id)) return null;
    const copy = duplicateSubtree(collections, requests, id, newId, Date.now());
    for (const c of copy.collections) await storage.saveCollection(c);
    for (const r of copy.requests) await storage.saveRequest(r);
    set((s) => ({ collections: [...s.collections, ...copy.collections], requests: [...s.requests, ...copy.requests] }));
    return copy.collections[0] ?? null;
  },

  async createRequest(collectionId, name, request) {
    const now = Date.now();
    const r: SavedRequest = {
      id: newId(),
      collectionId,
      name,
      sortOrder: now,
      request: toStoredRequest(request),
      createdAt: now,
      updatedAt: now,
    };
    await storage.saveRequest(r);
    set((s) => ({ requests: [...s.requests, r] }));
    return r;
  },

  async updateRequest(id, request) {
    const r = get().requests.find((x) => x.id === id);
    if (!r) return null;
    const next = { ...r, request: toStoredRequest(request), updatedAt: Date.now() };
    await storage.saveRequest(next);
    set((s) => ({ requests: s.requests.map((x) => (x.id === id ? next : x)) }));
    return next;
  },

  async renameRequest(id, name) {
    const r = get().requests.find((x) => x.id === id);
    if (!r || r.name === name) return;
    const next = { ...r, name, updatedAt: Date.now() };
    await storage.saveRequest(next);
    set((s) => ({ requests: s.requests.map((x) => (x.id === id ? next : x)) }));
  },

  async duplicateRequest(id) {
    const r = get().requests.find((x) => x.id === id);
    if (!r) return null;
    const now = Date.now();
    const copy: SavedRequest = { ...r, id: newId(), name: `${r.name} Copy`, sortOrder: r.sortOrder + 1, createdAt: now, updatedAt: now };
    await storage.saveRequest(copy);
    set((s) => ({ requests: [...s.requests, copy] }));
    return copy;
  },

  async deleteRequest(id) {
    await storage.deleteRequest(id);
    set((s) => ({ requests: s.requests.filter((r) => r.id !== id) }));
  },

  async applyMoves(changedCollections, changedRequests) {
    const now = Date.now();
    const cs = changedCollections.map((c) => ({ ...c, updatedAt: now }));
    const rs = changedRequests.map((r) => ({ ...r, updatedAt: now }));
    for (const c of cs) await storage.saveCollection(c);
    for (const r of rs) await storage.saveRequest(r);
    const cMap = new Map(cs.map((c) => [c.id, c]));
    const rMap = new Map(rs.map((r) => [r.id, r]));
    set((s) => ({
      collections: s.collections.map((c) => cMap.get(c.id) ?? c),
      requests: s.requests.map((r) => rMap.get(r.id) ?? r),
    }));
  },

  async replaceSubtree(rootId, nextCollections, nextRequests) {
    const { collections, requests } = get();
    const oldIds = new Set(descendantIds(collections, rootId));
    const nextC = new Set(nextCollections.map((c) => c.id));
    const nextR = new Set(nextRequests.map((r) => r.id));
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const strip = <T extends { createdAt: number; updatedAt: number }>({ createdAt: _c, updatedAt: _u, ...rest }: T) => rest;
    const prevC = new Map(collections.map((c) => [c.id, c]));
    const prevR = new Map(requests.map((r) => [r.id, r]));
    const savedC: Collection[] = [];
    const savedR: SavedRequest[] = [];
    for (const c of nextCollections) {
      const old = prevC.get(c.id);
      const merged = old ? { ...c, createdAt: old.createdAt, updatedAt: same(strip(old), strip(c)) ? old.updatedAt : Date.now() } : c;
      if (!old || !same(strip(old), strip(c))) await storage.saveCollection(merged);
      savedC.push(merged);
    }
    for (const r of nextRequests) {
      const old = prevR.get(r.id);
      const stored = { ...r, request: toStoredRequest(r.request) };
      const merged = old ? { ...stored, createdAt: old.createdAt, updatedAt: same(strip(old), strip(stored)) ? old.updatedAt : Date.now() } : stored;
      if (!old || !same(strip(old), strip(stored))) await storage.saveRequest(merged);
      savedR.push(merged);
    }
    const goneR = requests.filter((r) => oldIds.has(r.collectionId) && !nextR.has(r.id));
    for (const r of goneR) await storage.deleteRequest(r.id);
    const goneC = collections.filter((c) => oldIds.has(c.id) && !nextC.has(c.id));
    for (const c of goneC) await storage.deleteCollection(c.id);
    set((s) => ({
      collections: [...s.collections.filter((c) => !oldIds.has(c.id) && !nextC.has(c.id)), ...savedC],
      requests: [...s.requests.filter((r) => !oldIds.has(r.collectionId) && !nextR.has(r.id)), ...savedR],
    }));
  },

  async importTree(newCollections, newRequests) {
    const savedCollections: Collection[] = [];
    const savedRequests: SavedRequest[] = [];
    try {
      for (const c of newCollections) {
        await storage.saveCollection(c);
        savedCollections.push(c);
      }
      for (const r of newRequests) {
        const stored = { ...r, request: toStoredRequest(r.request) };
        await storage.saveRequest(stored);
        savedRequests.push(stored);
      }
    } finally {
      // Whatever was persisted is shown, even if a later write failed.
      set((s) => ({ collections: [...s.collections, ...savedCollections], requests: [...s.requests, ...savedRequests] }));
    }
  },

  async addHistory(partial) {
    const { response, ...rest } = partial;
    const entry: HistoryEntry = {
      ...rest,
      // Examples belong to the saved request, not to what was sent.
      request: { ...toStoredRequest(partial.request), examples: undefined },
      id: newId(),
      createdAt: Date.now(),
      ...(response ? { response: toStoredResponse(response) } : {}),
    };
    await storage.addHistory(entry, HISTORY_LIMIT);
    set((s) => ({ history: [entry, ...s.history].slice(0, HISTORY_LIMIT) }));
  },

  async deleteHistory(id) {
    await storage.deleteHistory(id);
    set((s) => ({ history: s.history.filter((h) => h.id !== id) }));
  },

  async clearHistory() {
    await storage.clearHistory();
    set({ history: [] });
  },
}));
