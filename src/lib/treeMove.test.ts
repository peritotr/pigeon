import { describe, expect, it } from 'vitest';
import { moveCollection, moveRequest, reorder } from './treeMove';
import { blankRequest } from './requestModel';
import type { Collection, SavedRequest } from '../types/workspace';

const c = (id: string, parentId: string | null, sortOrder: number): Collection => ({ id, parentId, name: id, sortOrder, createdAt: 0, updatedAt: 0 });
const r = (id: string, collectionId: string, sortOrder: number): SavedRequest => ({ id, collectionId, name: id, sortOrder, request: blankRequest(), createdAt: 0, updatedAt: 0 });

const collections = [c('A', null, 1), c('B', null, 2), c('A1', 'A', 1), c('A1x', 'A1', 1)];
const requests = [r('r1', 'A', 10), r('r2', 'A', 20), r('r3', 'A', 30), r('b1', 'B', 5)];

const ids = (list: Array<{ id: string; sortOrder: number }>) => list.map((x) => [x.id, x.sortOrder]);

describe('moveRequest', () => {
  it('reorders within a folder with integer sort orders', () => {
    const out = moveRequest(collections, requests, 'r3', { kind: 'before', requestId: 'r1' });
    expect(ids(out)).toEqual([['r3', 1024], ['r1', 2048], ['r2', 3072]]);
    expect(out.every((x) => Number.isInteger(x.sortOrder))).toBe(true);
  });
  it('moves into another folder (appended) and beside a request elsewhere', () => {
    const into = moveRequest(collections, requests, 'r1', { kind: 'into', collectionId: 'B' });
    expect(into.map((x) => [x.id, x.collectionId, x.sortOrder])).toEqual([['b1', 'B', 1024], ['r1', 'B', 2048]]);
    const after = moveRequest(collections, requests, 'b1', { kind: 'after', requestId: 'r1' });
    expect(after.map((x) => [x.id, x.collectionId])).toEqual([['r1', 'A'], ['b1', 'A'], ['r2', 'A'], ['r3', 'A']]);
  });
  it('ignores invalid drops', () => {
    expect(moveRequest(collections, requests, 'r1', { kind: 'before', requestId: 'r1' })).toEqual([]);
    expect(moveRequest(collections, requests, 'r1', { kind: 'before', collectionId: 'A' })).toEqual([]);
    expect(moveRequest(collections, requests, 'nope', { kind: 'into', collectionId: 'A' })).toEqual([]);
  });
});

describe('moveCollection', () => {
  it('reorders root collections and nests folders', () => {
    expect(moveCollection(collections, 'B', { kind: 'before', collectionId: 'A' }).map((x) => [x.id, x.parentId, x.sortOrder])).toEqual([
      ['B', null, 1024], ['A', null, 2048],
    ]);
    expect(moveCollection(collections, 'B', { kind: 'into', collectionId: 'A1' }).map((x) => [x.id, x.parentId])).toEqual([
      ['A1x', 'A1'], ['B', 'A1'],
    ]);
    expect(moveCollection(collections, 'A1x', { kind: 'after', collectionId: 'B' }).map((x) => [x.id, x.parentId])).toEqual([
      ['A', null], ['B', null], ['A1x', null],
    ]);
  });
  it('refuses moves into itself or a descendant', () => {
    expect(moveCollection(collections, 'A', { kind: 'into', collectionId: 'A' })).toEqual([]);
    expect(moveCollection(collections, 'A', { kind: 'into', collectionId: 'A1x' })).toEqual([]);
    expect(moveCollection(collections, 'A', { kind: 'before', collectionId: 'A1x' })).toEqual([]);
  });
});

describe('reorder', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  it('moves before / after', () => {
    expect(reorder(list, 'c', 'a', 'before').map((x) => x.id)).toEqual(['c', 'a', 'b']);
    expect(reorder(list, 'a', 'c', 'after').map((x) => x.id)).toEqual(['b', 'c', 'a']);
    expect(reorder(list, 'a', 'a', 'after')).toBe(list);
  });
});
