import { describe, expect, it } from 'vitest';
import { buildUrlWithParams, parseParamsFromUrl, rowsToRecord, splitUrl } from './urlParams';
import type { KeyValueRow } from '../types/http';

const row = (key: string, value: string, enabled = true, id = key): KeyValueRow => ({ id, key, value, enabled });

describe('splitUrl', () => {
  it('splits base, query and hash', () => {
    expect(splitUrl('https://a.com/x?y=1#top')).toEqual({ base: 'https://a.com/x', query: 'y=1', hash: '#top' });
    expect(splitUrl('https://a.com')).toEqual({ base: 'https://a.com', query: '', hash: '' });
  });
});

describe('parseParamsFromUrl', () => {
  it('parses and decodes query params', () => {
    const rows = parseParamsFromUrl('https://a.com?q=hello%20world&flag&x=a+b');
    expect(rows.map((r) => [r.key, r.value])).toEqual([
      ['q', 'hello world'],
      ['flag', ''],
      ['x', 'a b'],
    ]);
  });
  it('returns empty list without query', () => {
    expect(parseParamsFromUrl('https://a.com/path')).toEqual([]);
  });
  it('keeps disabled rows and reuses ids', () => {
    const prev = [row('a', '1', true, 'id-a'), row('off', 'x', false, 'id-off'), row('b', '2', true, 'id-b')];
    const rows = parseParamsFromUrl('https://a.com?a=9&b=8', prev);
    expect(rows).toEqual([row('a', '9', true, 'id-a'), row('off', 'x', false, 'id-off'), row('b', '8', true, 'id-b')]);
  });
  it('tolerates malformed escapes', () => {
    expect(parseParamsFromUrl('https://a.com?bad=%E0%A4%A')[0].value).toBe('%E0%A4%A');
  });
});

describe('buildUrlWithParams', () => {
  it('writes enabled rows and skips disabled/empty ones', () => {
    const url = buildUrlWithParams('https://a.com/x?old=1#h', [row('q', 'a b'), row('off', '1', false), row('', '')]);
    expect(url).toBe('https://a.com/x?q=a%20b#h');
  });
  it('removes query when no rows', () => {
    expect(buildUrlWithParams('https://a.com?x=1', [])).toBe('https://a.com');
  });
  it('preserves {{variables}}', () => {
    expect(buildUrlWithParams('{{base_url}}/u', [row('token', '{{token}}')])).toBe('{{base_url}}/u?token={{token}}');
  });
  it('round-trips', () => {
    const url = 'https://a.com/p?a=1&b=x%2Fy&c';
    expect(buildUrlWithParams(url, parseParamsFromUrl(url))).toBe(url);
  });
});

describe('rowsToRecord', () => {
  it('ignores disabled and blank keys', () => {
    expect(rowsToRecord([row('A', '1'), row('B', '2', false), row(' ', '3'), row(' C ', '4')])).toEqual({ A: '1', C: '4' });
  });
});
