import { describe, expect, it } from 'vitest';
import { evalJsonPath, runAssertions } from './assertions';
import type { Assertion } from '../types/assertions';
import type { HttpResponsePayload } from '../types/http';

const res: HttpResponsePayload = {
  status: 201,
  statusText: 'Created',
  timeMs: 142,
  sizeBytes: 100,
  headers: [
    { key: 'content-type', value: 'application/json; charset=utf-8' },
    { key: 'set-cookie', value: 'a=1' },
    { key: 'set-cookie', value: 'b=2' },
  ],
  body: JSON.stringify({ data: { orderId: 'ord_1', total: 42.5, items: [{ sku: 'A-1' }], paid: false, note: null } }),
  contentType: 'application/json',
  isBase64: false,
};

let n = 0;
const a = (source: Assertion['source'], operator: Assertion['operator'], expected = '', path = ''): Assertion => ({
  id: `a${++n}`, enabled: true, source, operator, expected, path,
});

describe('evalJsonPath', () => {
  const doc = { a: { 'b-c': [10, { d: 'x' }] }, 'with space': 1 };
  it('walks dot, bracket and index steps', () => {
    expect(evalJsonPath(doc, '$')).toEqual(doc);
    expect(evalJsonPath(doc, '$.a.b-c[1].d')).toBe('x');
    expect(evalJsonPath(doc, "$['with space']")).toBe(1);
    expect(evalJsonPath(doc, '$.a["b-c"][0]')).toBe(10);
  });
  it('reports missing steps and invalid paths', () => {
    expect(typeof evalJsonPath(doc, '$.nope.x')).toBe('symbol');
    expect(typeof evalJsonPath(doc, '$.a.b-c[9]')).toBe('symbol');
    expect(() => evalJsonPath(doc, 'a.b')).toThrow('must start with $');
    expect(() => evalJsonPath(doc, '$.a..b')).toThrow('Invalid JSON path');
  });
});

describe('runAssertions', () => {
  it('evaluates the design example (3 passed, 1 failed)', () => {
    const run = runAssertions(
      [
        a('status', 'equals', '201'),
        a('time', 'less_than', '100'),
        a('jsonpath', 'exists', '', '$.data.orderId'),
        a('header', 'contains', 'application/json', 'Content-Type'),
      ],
      res,
    );
    expect(run).toMatchObject({ passed: 3, failed: 1 });
    const failed = run?.results.find((r) => !r.pass);
    expect(failed).toMatchObject({ label: 'Response Time less than 100 ms', expectedText: 'less than 100 ms', actualText: '142 ms' });
  });

  it('expands {{variables}} in the path and expected value when a resolver is given', () => {
    const vars: Record<string, string> = { id: 'ord_1', field: 'orderId' };
    const resolve = (t: string) => t.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => vars[k] ?? _m);
    const run = runAssertions([a('jsonpath', 'equals', '{{id}}', '$.data.{{field}}')], res, resolve);
    expect(run?.results[0]).toMatchObject({ pass: true, label: '$.data.orderId equals ord_1' });
    // Without a resolver the text is compared literally.
    expect(runAssertions([a('jsonpath', 'equals', '{{id}}', '$.data.orderId')], res)?.passed).toBe(0);
  });

  it('compares JSON values by type', () => {
    const run = runAssertions(
      [
        a('jsonpath', 'equals', 'ord_1', '$.data.orderId'),
        a('jsonpath', 'equals', '42.5', '$.data.total'),
        a('jsonpath', 'equals', 'false', '$.data.paid'),
        a('jsonpath', 'equals', 'null', '$.data.note'),
        a('jsonpath', 'less_than', '50', '$.data.total'),
        a('jsonpath', 'contains', 'ord', '$.data.orderId'),
        a('jsonpath', 'exists', '', '$.data.missing'),
      ],
      res,
    );
    expect(run?.results.map((r) => r.pass)).toEqual([true, true, true, true, true, true, false]);
  });

  it('handles headers, disabled rules and non-JSON bodies', () => {
    const disabled = { ...a('status', 'equals', '500'), enabled: false };
    const run = runAssertions([a('header', 'exists', '', 'x-missing'), a('header', 'contains', 'b=2', 'set-cookie'), disabled], res);
    expect(run?.results.map((r) => [r.pass, r.actualText])).toEqual([
      [false, 'header not present'],
      [true, 'a=1, b=2'],
    ]);
    const html = runAssertions([a('jsonpath', 'exists', '', '$.x')], { ...res, body: '<html>' });
    expect(html?.results[0]).toMatchObject({ pass: false, actualText: 'response body is not JSON' });
    expect(runAssertions([disabled], res)).toBeNull();
  });

  it('accepts "100 ms" and thousands separators', () => {
    expect(runAssertions([a('time', 'less_than', '1,000 ms')], res)?.passed).toBe(1);
  });
});
