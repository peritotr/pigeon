import 'fake-indexeddb/auto';
import { defaultAuth } from '../../requestModel';
import { describe, expect, it } from 'vitest';
import { createWebStorage } from './storage';
import type { Collection, HistoryEntry, RequestDefinition, SavedRequest } from '../../../types/workspace';

let n = 0;
const fresh = () => createWebStorage(`test-${++n}`);
const req: RequestDefinition = { method: 'GET', url: 'https://x.test', params: [], headers: [], bodyMode: 'none', body: '', auth: defaultAuth(), tests: [] };
const col = (id: string, parentId: string | null = null): Collection => ({
  id, parentId, name: id, sortOrder: 0, createdAt: 1, updatedAt: 1,
});
const saved = (id: string, collectionId: string): SavedRequest => ({
  id, collectionId, name: id, sortOrder: 0, request: req, createdAt: 1, updatedAt: 1,
});
const hist = (i: number): HistoryEntry => ({
  id: `h${i}`, request: req, status: 200, timeMs: 1, sizeBytes: 1, error: null, createdAt: i,
});

describe('web StorageAdapter (Dexie) — same semantics as SQLite', () => {
  it('upserts collections and orders by sortOrder', async () => {
    const s = fresh();
    await s.saveCollection({ ...col('b'), sortOrder: 2 });
    await s.saveCollection({ ...col('a'), sortOrder: 1 });
    await s.saveCollection({ ...col('a'), sortOrder: 1, name: 'renamed' });
    const list = await s.listCollections();
    expect(list.map((c) => [c.id, c.name])).toEqual([['a', 'renamed'], ['b', 'b']]);
  });

  it('cascades collection delete to folders and requests', async () => {
    const s = fresh();
    await s.saveCollection(col('root'));
    await s.saveCollection(col('child', 'root'));
    await s.saveCollection(col('grand', 'child'));
    await s.saveCollection(col('other'));
    await s.saveRequest(saved('r1', 'grand'));
    await s.saveRequest(saved('r2', 'other'));
    await s.deleteCollection('root');
    expect((await s.listCollections()).map((c) => c.id)).toEqual(['other']);
    expect((await s.listRequests()).map((r) => r.id)).toEqual(['r2']);
  });

  it('rejects orphans like the SQLite foreign keys', async () => {
    const s = fresh();
    await expect(s.saveCollection(col('x', 'missing'))).rejects.toThrow();
    await expect(s.saveRequest(saved('r', 'missing'))).rejects.toThrow();
  });

  it('keeps only the newest history entries, newest first', async () => {
    const s = fresh();
    for (let i = 0; i < 12; i++) await s.addHistory(hist(i), 10);
    const list = await s.listHistory();
    expect(list).toHaveLength(10);
    expect(list[0].id).toBe('h11');
    expect(list[9].id).toBe('h2');
    await s.deleteHistory('h11');
    expect(await s.listHistory(1)).toEqual([hist(10)]);
    await s.clearHistory();
    expect(await s.listHistory()).toEqual([]);
  });

  it('stores environments ordered by sortOrder', async () => {
    const s = fresh();
    const e = (id: string, sortOrder: number) => ({ id, name: id, color: '', sortOrder, variables: [], createdAt: 1, updatedAt: 1 });
    await s.saveEnvironment(e('prod', 2));
    await s.saveEnvironment(e('global', 0));
    await s.saveEnvironment({ ...e('prod', 2), name: 'Production' });
    expect((await s.listEnvironments()).map((x) => [x.id, x.name])).toEqual([['global', 'global'], ['prod', 'Production']]);
    await s.deleteEnvironment('prod');
    expect(await s.listEnvironments()).toHaveLength(1);
  });

  it('stores key/value pairs', async () => {
    const s = fresh();
    expect(await s.getValue('session')).toBeNull();
    await s.setValue('session', '1');
    await s.setValue('session', '2');
    expect(await s.getValue('session')).toBe('2');
  });
});
