import { describe, expect, it } from 'vitest';
import { isSingularPath, JsonQueryError, queryJson } from './jsonQuery';

const doc = {
  data: [
    { id: 1, user: { name: 'Ali', tags: ['a', 'b'] } },
    { id: 2, user: { name: 'Ayşe', tags: [] } },
    { id: 3, user: { name: 'Can', tags: ['c'] } },
  ],
  meta: { total: 3, 'page-size': 10 },
};

describe('queryJson', () => {
  it('supports keys, indexes and negative indexes', () => {
    expect(queryJson(doc, '$.meta.total')).toEqual([3]);
    expect(queryJson(doc, "$.meta['page-size']")).toEqual([10]);
    expect(queryJson(doc, '$.data[0].user.name')).toEqual(['Ali']);
    expect(queryJson(doc, '$.data[-1].id')).toEqual([3]);
  });
  it('supports wildcards and slices', () => {
    expect(queryJson(doc, '$.data[*].id')).toEqual([1, 2, 3]);
    expect(queryJson(doc, '$.meta.*')).toEqual([3, 10]);
    expect(queryJson(doc, '$.data[0:2].id')).toEqual([1, 2]);
    expect(queryJson(doc, '$.data[1:].user.name')).toEqual(['Ayşe', 'Can']);
  });
  it('supports recursive descent', () => {
    expect(queryJson(doc, '$..name')).toEqual(['Ali', 'Ayşe', 'Can']);
    expect(queryJson(doc, '$..tags[*]')).toEqual(['a', 'b', 'c']);
  });
  it('returns [] for missing paths and the root for $', () => {
    expect(queryJson(doc, '$.nope.x')).toEqual([]);
    expect(queryJson(doc, '$.data[9]')).toEqual([]);
    expect(queryJson(doc, '$')).toEqual([doc]);
  });
  it('rejects invalid paths', () => {
    expect(() => queryJson(doc, 'data')).toThrow(JsonQueryError);
    expect(() => queryJson(doc, '$.data[')).toThrow('Invalid path');
  });
  it('detects singular paths', () => {
    expect(isSingularPath('$.data[0].id')).toBe(true);
    expect(isSingularPath('$.data[*].id')).toBe(false);
  });
});
