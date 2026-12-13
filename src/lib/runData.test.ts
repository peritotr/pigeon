import { describe, expect, it } from 'vitest';
import { iterationCount, MAX_ITERATIONS, parseCsv, parseRunData, rowFor, withDataRow } from './runData';
import { plannedSteps, stepKey } from './runner';
import { stepTitle, toJUnitXml } from './runReport';
import { resolveString, type VariableScope } from './variableResolver';
import { blankRequest } from './requestModel';
import type { SavedRequest } from '../types/workspace';

describe('parseCsv', () => {
  it('handles quotes, escaped quotes, commas, newlines in fields, CRLF and BOM', () => {
    const text = '﻿id,name,note\r\n1,"Lovelace, Ada","said ""hi"""\r\n2,Bob,"two\nlines"\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ['id', 'name', 'note'],
      ['1', 'Lovelace, Ada', 'said "hi"'],
      ['2', 'Bob', 'two\nlines'],
    ]);
  });
  it('keeps empty trailing fields and rejects an unclosed quote', () => {
    expect(parseCsv('a,b\n1,')).toEqual([['a', 'b'], ['1', '']]);
    expect(() => parseCsv('a\n"open')).toThrow('unclosed quote');
  });
});

describe('parseRunData', () => {
  it('reads CSV with a header row; short rows are padded', () => {
    expect(parseRunData('user,pass\nalice,1\nbob\n')).toEqual({
      columns: ['user', 'pass'],
      rows: [{ user: 'alice', pass: '1' }, { user: 'bob', pass: '' }],
    });
  });
  it('reads a JSON array; values become text', () => {
    const data = parseRunData('[{"id": 1, "ok": true, "tags": ["a"], "none": null}, {"id": 2, "extra": "x"}]');
    expect(data.columns).toEqual(['id', 'ok', 'tags', 'none', 'extra']);
    expect(data.rows[0]).toEqual({ id: '1', ok: 'true', tags: '["a"]', none: '' });
    expect(data.rows[1]).toEqual({ id: '2', extra: 'x' });
  });
  it('explains bad files', () => {
    expect(() => parseRunData('')).toThrow('empty');
    expect(() => parseRunData('a,b\n')).toThrow('no rows');
    expect(() => parseRunData('a,,c\n1,2,3')).toThrow('needs a name');
    expect(() => parseRunData('a,a\n1,2')).toThrow('appears twice');
    expect(() => parseRunData('a\n1,2')).toThrow('Row 2 has 2 values');
    expect(() => parseRunData('{"a":1}')).toThrow('must be an array');
    expect(() => parseRunData('[1]')).toThrow('Item 1 is not an object');
    expect(() => parseRunData('[{')).toThrow('Invalid JSON');
    expect(() => parseRunData(`a\n${'1\n'.repeat(MAX_ITERATIONS + 1)}`)).toThrow('limit');
  });
});

describe('iterations', () => {
  const data = parseRunData('user\nalice\nbob');
  it('defaults to one per row, else 1; an explicit count wins', () => {
    expect(iterationCount(undefined, null)).toBe(1);
    expect(iterationCount(undefined, data)).toBe(2);
    expect(iterationCount(5, data)).toBe(5);
    expect(iterationCount(MAX_ITERATIONS * 2, null)).toBe(MAX_ITERATIONS);
  });
  it('repeats the last row when there are more iterations than rows', () => {
    expect(rowFor(data, 0)).toEqual({ user: 'alice' });
    expect(rowFor(data, 4)).toEqual({ user: 'bob' });
    expect(rowFor(null, 0)).toBeUndefined();
  });
  it('data values override the environment for that iteration', () => {
    const env: VariableScope = new Map([
      ['user', { name: 'user', value: 'env-user', source: 'Dev', isSecret: false }],
      ['base', { name: 'base', value: 'http://x', source: 'Dev', isSecret: false }],
    ]);
    const s = withDataRow(env, data, 1);
    expect(resolveString('{{base}}/{{user}}', s)).toBe('http://x/bob');
    expect(s.get('user')?.source).toBe('Data row 2');
    expect(withDataRow(env, data, 9).get('user')?.source).toBe('Data row 2');
    expect(withDataRow(env, null, 0)).toBe(env);
    expect(env.get('user')?.value).toBe('env-user'); // not mutated
  });
  it('plans steps per iteration with unique keys and report titles', () => {
    const r = (id: string): SavedRequest => ({ id, collectionId: 'c', name: id.toUpperCase(), sortOrder: 0, createdAt: 0, updatedAt: 0, request: blankRequest('http://x') });
    const items = [{ request: r('a'), folder: '' }, { request: r('b'), folder: 'F' }];
    expect(plannedSteps(items, 1).map((s) => [s.item, s.iteration, stepKey(s)])).toEqual([[0, undefined, 'a'], [1, undefined, 'b']]);
    const two = plannedSteps(items, 2);
    expect(two.map((s) => stepKey(s))).toEqual(['1:a', '1:b', '2:a', '2:b']);
    expect(two.map((s) => s.item)).toEqual([0, 1, 0, 1]);
    expect(stepTitle(two[2])).toBe('A [iteration 2]');
    const xml = toJUnitXml({ name: 'C', environment: 'E', startedAt: 0, durationMs: 0, steps: two.map(({ item: _i, ...s }) => ({ ...s, status: 'passed' as const })) });
    expect(xml).toContain('name="B [iteration 2]"');
    expect(xml).toContain('tests="4"');
  });
});
