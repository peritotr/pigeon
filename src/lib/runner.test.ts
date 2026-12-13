import { describe, expect, it } from 'vitest';
import { requestsInRunOrder, stepStatus, summarize, type RunStep } from './runner';
import { blankRequest } from './requestModel';
import type { Collection, SavedRequest } from '../types/workspace';

const c = (id: string, parentId: string | null, sortOrder = 0): Collection => ({ id, parentId, name: id.toUpperCase(), sortOrder, createdAt: 0, updatedAt: 0 });
const r = (id: string, collectionId: string, sortOrder = 0): SavedRequest => ({ id, collectionId, name: id, sortOrder, request: blankRequest(), createdAt: 0, updatedAt: 0 });

describe('requestsInRunOrder', () => {
  const collections = [c('root', null), c('auth', 'root', 0), c('orders', 'root', 1), c('nested', 'orders', 0)];
  const requests = [r('top', 'root'), r('login', 'auth'), r('list', 'orders', 1), r('create', 'orders', 0), r('deep', 'nested')];
  it('walks folders first, depth-first, with folder paths', () => {
    expect(requestsInRunOrder(collections, requests, 'root').map((x) => [x.request.id, x.folder])).toEqual([
      ['login', 'AUTH'],
      ['deep', 'ORDERS / NESTED'],
      ['create', 'ORDERS'],
      ['list', 'ORDERS'],
      ['top', ''],
    ]);
  });
  it('can start at a sub-folder', () => {
    expect(requestsInRunOrder(collections, requests, 'orders').map((x) => [x.request.id, x.folder])).toEqual([
      ['deep', 'NESTED'],
      ['create', ''],
      ['list', ''],
    ]);
    expect(requestsInRunOrder(collections, requests, 'missing')).toEqual([]);
  });
});

describe('stepStatus / summarize', () => {
  const pass = { id: 'a', pass: true, label: '', expectedText: '', actualText: '' };
  const fail = { ...pass, id: 'b', pass: false };
  it('derives step status', () => {
    expect(stepStatus(true, [pass])).toBe('passed');
    expect(stepStatus(true, [])).toBe('passed');
    expect(stepStatus(true, [pass, fail])).toBe('failed');
    expect(stepStatus(false, [])).toBe('error');
  });
  it('summarises a run', () => {
    const step = (status: RunStep['status'], assertions = [pass]): RunStep => ({
      requestId: status, name: status, folder: '', method: 'GET', status, assertions, captured: [],
    });
    expect(summarize([step('passed'), step('failed', [pass, fail]), step('error', []), step('cancelled', [])], 1234)).toEqual({
      total: 4, passed: 1, failed: 1, errors: 1, skipped: 1, assertionsPassed: 2, assertionsFailed: 1, durationMs: 1234,
    });
  });
});
