import { describe, expect, it } from 'vitest';
import { blankRequest } from './requestModel';
import { folderChanges, fromFolderFiles, isManagedPath, mergeEnvironments, slugify, stableJson, toFolderFiles, type FolderFile } from './workspaceFolder';
import type { Collection, Environment, SavedRequest } from '../types/workspace';

const col = (id: string, name: string, parentId: string | null, sortOrder = 0, extra: Partial<Collection> = {}): Collection => ({ id, parentId, name, sortOrder, createdAt: 1, updatedAt: 1, ...extra });
const req = (id: string, collectionId: string, name: string, sortOrder: number, url: string): SavedRequest => ({
  id, collectionId, name, sortOrder, createdAt: 1, updatedAt: 1,
  request: { ...blankRequest(url), headers: [{ id: 'rnd-1', key: 'Accept', value: 'json', enabled: true }, { id: 'rnd-2', key: '', value: '', enabled: true }], tests: [{ id: 'rnd-3', enabled: true, source: 'status', path: '', operator: 'equals', expected: '200' }] },
});
const collections = [
  col('root', 'Shop API', null, 0, { auth: { type: 'bearer', token: '{{token}}', username: '', password: '', apiKeyName: '', apiKeyValue: '', apiKeyIn: 'header' } }),
  col('f1', 'Orders', 'root', 0),
  col('f2', 'Orders', 'root', 1),
  col('other', 'Other', null, 1),
];
const requests = [req('r1', 'f1', 'Create Order', 0, '{{base}}/orders'), req('r2', 'f1', 'List', 1, '{{base}}/orders'), req('r3', 'root', 'Health', 0, '{{base}}/health'), req('x', 'other', 'Elsewhere', 0, 'x')];
const envs: Environment[] = [
  { id: 'global', name: 'Global', color: '', sortOrder: 0, createdAt: 1, updatedAt: 1, variables: [] },
  { id: 'e1', name: 'Staging', color: '#f00', sortOrder: 1, createdAt: 1, updatedAt: 1, variables: [{ id: 'v1', key: 'base', value: 'https://stg', enabled: true, isSecret: false }, { id: 'v2', key: 'token', value: 's3cret', enabled: true, isSecret: true }] },
];

describe('folder format', () => {
  const files = toFolderFiles('root', collections, requests, envs);

  it('writes one file per request with stable, unique names and no secrets', () => {
    expect(files.map((f) => f.path)).toEqual([
      'collection.json',
      'environments/staging.env.json',
      'health.request.json',
      'orders-2/_folder.json',
      'orders/_folder.json',
      'orders/create-order.request.json',
      'orders/list.request.json',
    ]);
    const root = JSON.parse(files[0].content);
    expect(root).toMatchObject({ format: 'pigeon/workspace@1', id: 'root', name: 'Shop API', order: ['orders/', 'orders-2/', 'health.request.json'] });
    expect(root.auth.type).toBe('bearer');
    const create = files.find((f) => f.path === 'orders/create-order.request.json')!.content;
    expect(create).not.toContain('rnd-');
    expect(JSON.parse(create).request.headers).toEqual([{ enabled: true, key: 'Accept', value: 'json' }]);
    const env = JSON.parse(files[1].content);
    expect(env.values).toContainEqual({ key: 'token', value: '', type: 'secret', enabled: true });
    expect(files.some((f) => f.content.includes('s3cret'))).toBe(false);
    expect(files.some((f) => f.content.includes('Elsewhere'))).toBe(false);
  });

  it('is deterministic and round-trips (ids, order, auth, tests)', () => {
    expect(toFolderFiles('root', collections, requests, envs)).toEqual(files);
    let n = 0;
    const { workspace, problems } = fromFolderFiles(files, () => `new-${++n}`, 5);
    expect(problems).toEqual([]);
    expect(workspace!.root).toMatchObject({ id: 'root', name: 'Shop API', parentId: null });
    expect(workspace!.collections.map((c) => [c.id, c.parentId, c.sortOrder])).toEqual([['root', null, 0], ['f1', 'root', 0], ['f2', 'root', 1]]);
    expect(workspace!.requests.map((r) => [r.id, r.collectionId, r.sortOrder, r.name])).toEqual([['r1', 'f1', 0, 'Create Order'], ['r2', 'f1', 1, 'List'], ['r3', 'root', 2, 'Health']]);
    expect(workspace!.requests[0].request.tests[0]).toMatchObject({ source: 'status', expected: '200' });
    // Reading and writing again gives the same files.
    expect(toFolderFiles('root', workspace!.collections, workspace!.requests, [envs[1]])).toEqual(files);
  });

  it('reports conflict markers, bad JSON and duplicate ids, and keeps the rest', () => {
    const broken: FolderFile[] = files.map((f) =>
      f.path === 'orders/list.request.json' ? { ...f, content: '<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> branch\n' } : f.path === 'health.request.json' ? { ...f, content: '{ nope' } : f,
    );
    broken.push({ path: 'orders/copy.request.json', content: stableJson({ id: 'r1', name: 'Copy', request: {} }) });
    broken.push({ path: 'README.md', content: '# notes' });
    const { workspace, problems } = fromFolderFiles(broken, () => 'fresh');
    expect(problems.map((p) => [p.path, p.message.split(' ')[0]])).toEqual([
      ['orders/list.request.json', 'contains'],
      ['orders/copy.request.json', 'duplicate'],
      ['health.request.json', 'invalid'],
    ]);
    expect(workspace!.requests.map((r) => r.name)).toEqual(['Create Order', 'Copy']);
    expect(workspace!.requests[1].id).toBe('fresh');
    expect(fromFolderFiles([], () => 'x').workspace).toBeNull();
  });

  it('reads folders written under the old api-client format without a warning', () => {
    const old = files.map((f) => (f.path === 'collection.json' ? { ...f, content: f.content.replace('pigeon/workspace@1', 'api-client/workspace@1') } : f));
    const { workspace, problems } = fromFolderFiles(old, () => 'x');
    expect(problems).toEqual([]);
    expect(workspace!.requests).toHaveLength(3);
  });

  it('computes writes and managed deletions only', () => {
    const changed = toFolderFiles('root', collections, requests.filter((r) => r.id !== 'r2').map((r) => (r.id === 'r3' ? { ...r, name: 'Ping' } : r)), envs);
    const { write, remove } = folderChanges([...files, { path: 'README.md', content: 'x' }], changed);
    expect(write.map((f) => f.path).sort()).toEqual(['collection.json', 'orders/_folder.json', 'ping.request.json']);
    expect(remove.sort()).toEqual(['health.request.json', 'orders/list.request.json']);
    expect(isManagedPath('README.md')).toBe(false);
  });

  it('slugs and environment merge keep local secrets', () => {
    expect(slugify('Çay Siparişi / İptal')).toBe('cay-siparisi-iptal');
    expect(slugify('_folder')).toBe('folder');
    expect(slugify('environments')).toBe('item-environments');
    const incoming: Environment[] = [{ ...envs[1], variables: [{ id: 'n1', key: 'base', value: 'https://new', enabled: true, isSecret: false }, { id: 'n2', key: 'token', value: '', enabled: true, isSecret: true }] }];
    const merged = mergeEnvironments(envs, incoming);
    expect(merged[0].variables.map((v) => [v.key, v.value, v.id])).toEqual([['base', 'https://new', 'v1'], ['token', 's3cret', 'v2']]);
  });
});
