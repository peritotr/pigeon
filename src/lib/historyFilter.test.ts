import { describe, expect, it } from 'vitest';
import { blankRequest } from './requestModel';
import { filterHistory, parseHistoryQuery, sinceCutoff, statusValues, toggleStatusValue, tokenize } from './historyFilter';
import type { HistoryEntry } from '../types/workspace';
import type { HttpMethod } from '../types/http';

const NOW = new Date('2026-12-12T15:00:00').getTime();
let seq = 0;

function entry(p: { method?: HttpMethod; url?: string; status?: number | null; timeMs?: number | null; error?: string | null; ago?: number; body?: string; base64?: boolean }): HistoryEntry {
  seq += 1;
  return {
    id: `h${seq}`,
    createdAt: NOW - (p.ago ?? 0),
    status: p.status === undefined ? 200 : p.status,
    timeMs: p.timeMs === undefined ? 100 : p.timeMs,
    sizeBytes: 10,
    error: p.error ?? null,
    request: { ...blankRequest(p.url ?? 'https://api.example.com/users'), method: p.method ?? 'GET' },
    response:
      p.body === undefined
        ? undefined
        : { status: 200, statusText: 'OK', timeMs: 1, sizeBytes: 1, headers: [], body: p.body, contentType: 'application/json', isBase64: !!p.base64, truncated: false },
  };
}

const ids = (list: HistoryEntry[]) => list.map((e) => e.id);

describe('tokenize', () => {
  it('keeps quoted values together, also after a key', () => {
    expect(tokenize('body:"not found" users "a b"')).toEqual(['body:"not found"', 'users', '"a b"']);
  });
});

describe('parseHistoryQuery', () => {
  it('treats unknown keys and invalid values as free text', () => {
    const q = parseHistoryQuery('foo:bar status:abc');
    expect(q.terms.map((t) => t.kind)).toEqual(['text', 'text']);
  });
  it('is empty for blank input', () => {
    expect(parseHistoryQuery('   ').empty).toBe(true);
  });
});

describe('filterHistory', () => {
  const get = entry({ method: 'GET', url: 'https://api.example.com/users', status: 200, timeMs: 80 });
  const post = entry({ method: 'POST', url: 'https://api.example.com/orders', status: 201, timeMs: 900 });
  const notFound = entry({ method: 'GET', url: 'http://localhost:4010/missing', status: 404, timeMs: 5, body: '{"error":"Not Found"}' });
  const boom = entry({ method: 'DELETE', url: 'https://other.dev/x', status: 503, timeMs: 1500, ago: 3 * 86_400_000 });
  const failed = entry({ method: 'GET', url: 'https://down.example.org/', status: null, timeMs: null, error: 'connection refused', ago: 2 * 3_600_000 });
  const binary = entry({ url: 'https://api.example.com/img', body: 'not found', base64: true });
  const all = [get, post, notFound, boom, failed, binary];
  const run = (q: string) => ids(filterHistory(all, q, NOW));

  it('returns everything for an empty query', () => {
    expect(run('')).toEqual(ids(all));
  });
  it('matches free text against URL, method and error, all terms required', () => {
    expect(run('orders')).toEqual([post.id]);
    expect(run('refused')).toEqual([failed.id]);
    expect(run('delete')).toEqual([boom.id]);
    expect(run('example users')).toEqual([get.id]);
  });
  it('filters by method list', () => {
    expect(run('method:post,delete')).toEqual([post.id, boom.id]);
    expect(run('m:get localhost')).toEqual([notFound.id]);
  });
  it('filters by status class, code, comparison and errors', () => {
    expect(run('status:2xx')).toEqual([get.id, post.id, binary.id]);
    expect(run('status:404')).toEqual([notFound.id]);
    expect(run('status:4xx,5xx')).toEqual([notFound.id, boom.id]);
    expect(run('status:>=400')).toEqual([notFound.id, boom.id]);
    expect(run('status:err')).toEqual([failed.id]);
  });
  it('filters by host', () => {
    expect(run('host:localhost')).toEqual([notFound.id]);
    expect(run('host:example.')).toEqual([get.id, post.id, failed.id, binary.id]);
  });
  it('filters by duration', () => {
    expect(run('time:>500')).toEqual([post.id, boom.id]);
    expect(run('time:>1s')).toEqual([boom.id]);
    expect(run('t:<=80ms')).toEqual([get.id, notFound.id]);
  });
  it('filters by age', () => {
    expect(run('since:1h')).toEqual([get.id, post.id, notFound.id, binary.id]);
    expect(run('since:1d')).toEqual([get.id, post.id, notFound.id, failed.id, binary.id]);
    expect(run('since:today status:err')).toEqual([failed.id]);
  });
  it('searches stored text response bodies, skipping binary ones', () => {
    expect(run('body:"not found"')).toEqual([notFound.id]);
  });
});

describe('sinceCutoff', () => {
  it('understands units and calendar words', () => {
    expect(sinceCutoff('30m', NOW)).toBe(NOW - 30 * 60_000);
    expect(sinceCutoff('2w', NOW)).toBe(NOW - 14 * 86_400_000);
    expect(sinceCutoff('today', NOW)).toBe(new Date('2026-12-12T00:00:00').getTime());
    expect(sinceCutoff('yesterday', NOW)).toBe(new Date('2026-12-11T00:00:00').getTime());
    expect(sinceCutoff('soon', NOW)).toBeNull();
  });
});

describe('status chips', () => {
  it('toggles values while keeping the rest of the query', () => {
    let q = toggleStatusValue('users method:get', '4xx');
    expect(q).toBe('users method:get status:4xx');
    q = toggleStatusValue(q, 'err');
    expect(statusValues(q)).toEqual(['4xx', 'err']);
    q = toggleStatusValue(q, '4xx');
    expect(q).toBe('users method:get status:err');
    expect(toggleStatusValue(q, 'err')).toBe('users method:get');
  });
});
