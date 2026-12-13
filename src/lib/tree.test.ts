import { describe, expect, it } from 'vitest';
import { defaultAuth } from './requestModel';
import { ancestorIds, buildTree, collectionIds, collectionOptions, descendantIds, duplicateSubtree, filterTree } from './tree';
import type { Collection, SavedRequest } from '../types/workspace';

const c = (id: string, parentId: string | null, sortOrder = 0, name = id): Collection => ({
  id, parentId, name, sortOrder, createdAt: 0, updatedAt: 0,
});
const r = (id: string, collectionId: string, url = `https://x.test/${id}`, sortOrder = 0): SavedRequest => ({
  id, collectionId, name: id, sortOrder, createdAt: 0, updatedAt: 0,
  request: { method: 'GET', url, params: [], headers: [], bodyMode: 'none', body: '', auth: defaultAuth(), tests: [] },
});

const collections = [c('api', null, 1, 'API'), c('users', 'api', 0, 'Users'), c('admin', 'users', 0, 'Admin'), c('misc', null, 0, 'Misc')];
const requests = [r('list', 'users', 'https://x.test/users'), r('me', 'api', 'https://x.test/me'), r('root', 'admin'), r('ping', 'misc', 'https://x.test/ping')];

describe('buildTree', () => {
  it('nests folders before requests and sorts by sortOrder', () => {
    const tree = buildTree(collections, requests);
    expect(tree.map((n) => n.collection.id)).toEqual(['misc', 'api']);
    const api = tree[1];
    expect(api.children.map((n) => (n.type === 'collection' ? n.collection.id : n.request.id))).toEqual(['users', 'me']);
    const users = api.children[0];
    expect(users.type === 'collection' && users.depth).toBe(1);
  });
  it('drops orphans and survives cycles', () => {
    const tree = buildTree([c('a', 'b'), c('b', 'a'), c('ok', null)], [r('x', 'nope')]);
    expect(tree.map((n) => n.collection.id)).toEqual(['ok']);
  });
});

describe('filterTree', () => {
  const tree = buildTree(collections, requests);
  it('keeps matching requests with their ancestors', () => {
    const out = filterTree(tree, 'ROOT');
    expect(collectionIds(out)).toEqual(['api', 'users', 'admin']);
  });
  it('matches by URL', () => {
    expect(collectionIds(filterTree(tree, '/ping'))).toEqual(['misc']);
  });
  it('keeps whole subtree of a matching folder', () => {
    const out = filterTree(tree, 'users');
    const users = out[0].children.find((n) => n.type === 'collection');
    expect(users && users.type === 'collection' && users.children.length).toBe(2);
  });
  it('returns everything for empty query and nothing for no match', () => {
    expect(filterTree(tree, '  ')).toBe(tree);
    expect(filterTree(tree, 'zzz')).toEqual([]);
  });
});

describe('id helpers', () => {
  it('descendants and ancestors', () => {
    expect(descendantIds(collections, 'api')).toEqual(['api', 'users', 'admin']);
    expect(ancestorIds(collections, 'admin')).toEqual(['api', 'users', 'admin']);
  });
  it('collectionOptions builds path labels', () => {
    expect(collectionOptions(buildTree(collections, requests)).map((o) => o.label)).toEqual([
      'Misc', 'API', 'API / Users', 'API / Users / Admin',
    ]);
  });
});

describe('duplicateSubtree', () => {
  it('copies folders and requests with new ids, parents first', () => {
    let i = 0;
    const out = duplicateSubtree(collections, requests, 'users', () => `n${++i}`, 99);
    expect(out.collections.map((x) => [x.id, x.parentId, x.name])).toEqual([
      ['n1', 'api', 'Users Copy'],
      ['n2', 'n1', 'Admin'],
    ]);
    expect(out.requests.map((x) => [x.collectionId, x.name])).toEqual([
      ['n1', 'list'],
      ['n2', 'root'],
    ]);
    expect(new Set(out.requests.map((x) => x.id)).size).toBe(2);
  });
});
