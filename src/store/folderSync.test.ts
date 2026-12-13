import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, Environment, HistoryEntry, SavedRequest } from '../types/workspace';

// ---- in-memory platform: storage + a fake workspace folder ----
const folder = new Map<string, string>();
let onChange: (() => void) | null = null;
const writes: Array<{ write: string[]; remove: string[] }> = [];

vi.mock('../lib/platform', () => {
  const kv = new Map<string, string>();
  const tables = { c: new Map<string, Collection>(), r: new Map<string, SavedRequest>(), e: new Map<string, Environment>(), h: new Map<string, HistoryEntry>() };
  return {
    platformName: 'desktop',
    storage: {
      listCollections: async () => [...tables.c.values()],
      saveCollection: async (c: Collection) => void tables.c.set(c.id, c),
      deleteCollection: async (id: string) => void tables.c.delete(id),
      listRequests: async () => [...tables.r.values()],
      saveRequest: async (r: SavedRequest) => void tables.r.set(r.id, r),
      deleteRequest: async (id: string) => void tables.r.delete(id),
      listHistory: async () => [],
      addHistory: async () => undefined,
      deleteHistory: async () => undefined,
      clearHistory: async () => undefined,
      listEnvironments: async () => [...tables.e.values()],
      saveEnvironment: async (e: Environment) => void tables.e.set(e.id, e),
      deleteEnvironment: async (id: string) => void tables.e.delete(id),
      getValue: async (k: string) => kv.get(k) ?? null,
      setValue: async (k: string, v: string) => void kv.set(k, v),
    },
    workspaceFolders: {
      supported: true,
      pickFolder: async () => '/repo/api',
      read: async () => [...folder].map(([path, content]) => ({ path, content })),
      write: async (_root: string, write: Array<{ path: string; content: string }>, remove: string[]) => {
        writes.push({ write: write.map((f) => f.path), remove });
        for (const f of write) folder.set(f.path, f.content);
        for (const p of remove) folder.delete(p);
      },
      watch: async (_root: string, cb: () => void) => {
        onChange = cb;
        return () => (onChange = null);
      },
      unlink: async () => undefined,
    },
    http: {},
    files: {},
    oauth: {},
    mockServer: { supported: false },
    secretStorageLabel: () => 'memory',
  };
});

const { useCollectionStore } = await import('./useCollectionStore');
const { useEnvStore } = await import('./useEnvStore');
const { useTabStore } = await import('./useTabStore');
const { saveCollectionToFolder, useFolderLinkStore, initFolderSync, openWorkspaceFolder, unlinkFolder } = await import('./folderSync');
const { blankRequest } = await import('../lib/requestModel');

const settle = () => new Promise((r) => setTimeout(r, 500));

describe('folder sync', () => {
  beforeEach(async () => {
    folder.clear();
    writes.length = 0;
    useCollectionStore.setState({ collections: [], requests: [] });
    useEnvStore.setState({ environments: [{ id: 'global', name: 'Global', color: '', sortOrder: 0, createdAt: 0, updatedAt: 0, variables: [] }], activeId: null });
    await initFolderSync();
  });

  it('writes the collection, follows edits and reloads external changes', async () => {
    const col = await useCollectionStore.getState().createCollection(null, 'Shop');
    const r = await useCollectionStore.getState().createRequest(col.id, 'List Orders', blankRequest('{{base}}/orders'));
    await saveCollectionToFolder(col.id);
    expect(useFolderLinkStore.getState().links[col.id]).toBe('/repo/api');
    expect([...folder.keys()].sort()).toEqual(['collection.json', 'list-orders.request.json']);

    // app → folder: a rename moves the file.
    await useCollectionStore.getState().renameRequest(r.id, 'All Orders');
    await settle();
    expect([...folder.keys()].sort()).toEqual(['all-orders.request.json', 'collection.json']);
    expect(writes.at(-1)?.remove).toEqual(['list-orders.request.json']);

    // Our own write coming back through the watcher changes nothing.
    const writesBefore = writes.length;
    onChange?.();
    await settle();
    expect(writes.length).toBe(writesBefore);

    // A clean open tab follows the file; folder → app (e.g. git pull).
    const tabId = useTabStore.getState().newTab({ savedRequestId: r.id, name: 'All Orders', request: useCollectionStore.getState().requests[0].request });
    const file = JSON.parse(folder.get('all-orders.request.json')!);
    file.request.url = '{{base}}/v2/orders';
    folder.set('all-orders.request.json', JSON.stringify(file));
    folder.set('health.request.json', JSON.stringify({ id: 'h1', name: 'Health', request: { method: 'GET', url: '{{base}}/health' } }));
    onChange?.();
    await settle();
    const reqs = useCollectionStore.getState().requests;
    expect(reqs.map((x) => [x.name, x.request.url]).sort()).toEqual([['All Orders', '{{base}}/v2/orders'], ['Health', '{{base}}/health']]);
    expect(useTabStore.getState().tabs.find((t) => t.id === tabId)?.request.url).toBe('{{base}}/v2/orders');
    // Reloading did not write back.
    expect(writes.length).toBe(writesBefore);

    // A broken file is reported and the rest still loads.
    folder.set('health.request.json', '<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> x\n');
    onChange?.();
    await settle();
    expect(useFolderLinkStore.getState().problems[col.id]?.[0]?.path).toBe('health.request.json');
    expect(useCollectionStore.getState().requests.map((x) => x.name)).toEqual(['All Orders']);

    await unlinkFolder(col.id);
    expect(useFolderLinkStore.getState().links[col.id]).toBeUndefined();
  });

  it('opens a folder as a new collection, with environments (secrets stay local)', async () => {
    folder.set('collection.json', JSON.stringify({ format: 'pigeon/workspace@1', id: 'ws1', name: 'From Git', order: ['ping.request.json'] }));
    folder.set('ping.request.json', JSON.stringify({ id: 'p1', name: 'Ping', request: { method: 'GET', url: '{{base}}/ping' } }));
    folder.set('environments/dev.env.json', JSON.stringify({ id: 'env1', name: 'Dev', values: [{ key: 'base', value: 'http://dev', enabled: true, type: 'default' }, { key: 'token', value: '', enabled: true, type: 'secret' }] }));
    await openWorkspaceFolder();
    const c = useCollectionStore.getState().collections.find((x) => x.name === 'From Git');
    expect(c?.id).toBe('ws1');
    expect(useCollectionStore.getState().requests.find((x) => x.id === 'p1')?.collectionId).toBe('ws1');
    const dev = useEnvStore.getState().environments.find((e) => e.name === 'Dev');
    expect(dev?.variables.map((v) => [v.key, v.value, v.isSecret])).toEqual([['base', 'http://dev', false], ['token', '', true]]);

    // The local secret value is never written to the folder.
    await useEnvStore.getState().saveAll(useEnvStore.getState().environments.map((e) => (e.id === dev?.id ? { ...e, variables: e.variables.map((v) => (v.key === 'token' ? { ...v, value: 'sekret' } : v)) } : e)));
    await settle();
    expect([...folder.values()].some((v) => v.includes('sekret'))).toBe(false);
  });
});
