import Dexie, { type Table } from 'dexie';
import type { StorageAdapter } from '../types';
import { StorageError } from '../types';
import { HISTORY_LIMIT, type Collection, type Environment, type HistoryEntry, type SavedRequest } from '../../../types/workspace';

interface KvRow {
  key: string;
  value: string;
}

/** Same tables as the SQLite schema (src-tauri/src/db/mod.rs). */
class AppDatabase extends Dexie {
  collections!: Table<Collection, string>;
  savedRequests!: Table<SavedRequest, string>;
  history!: Table<HistoryEntry, string>;
  kv!: Table<KvRow, string>;
  environments!: Table<Environment, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      collections: 'id, parentId',
      savedRequests: 'id, collectionId',
      history: 'id, createdAt',
      kv: 'key',
    });
    this.version(2).stores({ environments: 'id' });
  }
}

const bySortOrder = <T extends { sortOrder: number; createdAt: number }>(a: T, b: T) =>
  a.sortOrder - b.sortOrder || a.createdAt - b.createdAt;

async function wrap<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (e) {
    throw new StorageError(`Browser storage error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function createWebStorage(dbName = 'api-client'): StorageAdapter {
  const db = new AppDatabase(dbName);

  return {
    listCollections: () => wrap(async () => (await db.collections.toArray()).sort(bySortOrder)),
    saveCollection: (c) =>
      wrap(async () => {
        if (c.parentId !== null && !(await db.collections.get(c.parentId))) {
          throw new Error(`Parent collection not found: ${c.parentId}`);
        }
        await db.collections.put(c);
      }),
    deleteCollection: (id) =>
      wrap(() =>
        db.transaction('rw', db.collections, db.savedRequests, async () => {
          // Collect the whole subtree (mirrors ON DELETE CASCADE).
          const ids = [id];
          for (let i = 0; i < ids.length; i++) {
            const children = await db.collections.where('parentId').equals(ids[i]).primaryKeys();
            ids.push(...children);
          }
          await db.savedRequests.where('collectionId').anyOf(ids).delete();
          await db.collections.bulkDelete(ids);
        }),
      ),

    listRequests: () => wrap(async () => (await db.savedRequests.toArray()).sort(bySortOrder)),
    saveRequest: (r) =>
      wrap(async () => {
        if (!(await db.collections.get(r.collectionId))) {
          throw new Error(`Collection not found: ${r.collectionId}`);
        }
        await db.savedRequests.put(r);
      }),
    deleteRequest: (id) => wrap(() => db.savedRequests.delete(id)),

    listHistory: (limit = HISTORY_LIMIT) =>
      wrap(() => db.history.orderBy('createdAt').reverse().limit(limit).toArray()),
    addHistory: (entry, maxEntries = HISTORY_LIMIT) =>
      wrap(() =>
        db.transaction('rw', db.history, async () => {
          await db.history.put(entry);
          const excess = await db.history.orderBy('createdAt').reverse().offset(maxEntries).primaryKeys();
          if (excess.length) await db.history.bulkDelete(excess);
        }),
      ),
    deleteHistory: (id) => wrap(() => db.history.delete(id)),
    clearHistory: () => wrap(() => db.history.clear()),

    listEnvironments: () => wrap(async () => (await db.environments.toArray()).sort(bySortOrder)),
    saveEnvironment: (e) => wrap(async () => void (await db.environments.put(e))),
    deleteEnvironment: (id) => wrap(() => db.environments.delete(id)),

    getValue: (key) => wrap(async () => (await db.kv.get(key))?.value ?? null),
    setValue: (key, value) => wrap(async () => void (await db.kv.put({ key, value }))),
  };
}
