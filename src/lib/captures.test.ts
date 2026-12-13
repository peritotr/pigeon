import { describe, expect, it } from 'vitest';
import { extractCaptures } from './captures';
import type { Capture } from '../types/assertions';
import type { HttpResponsePayload } from '../types/http';

const res: HttpResponsePayload = {
  status: 200, statusText: 'OK', timeMs: 1, sizeBytes: 1, contentType: 'application/json', isBase64: false,
  headers: [{ key: 'X-Request-Id', value: 'req_9' }],
  body: JSON.stringify({ data: { token: 'tok_1', user: { id: 7 }, list: [{ id: 'a' }, { id: 'b' }] } }),
};
let n = 0;
const c = (source: Capture['source'], path: string, variable: string, enabled = true): Capture => ({ id: `c${++n}`, enabled, source, path, variable });

describe('extractCaptures', () => {
  it('reads JSON paths (first match, non-strings as JSON), headers and status', () => {
    const out = extractCaptures(
      [c('jsonpath', '$.data.token', 'token'), c('jsonpath', '$.data.user', 'user'), c('jsonpath', '$.data.list[*].id', 'first'), c('header', 'x-request-id', 'rid'), c('status', '', 'code')],
      res,
    );
    expect(out.map((r) => [r.variable, r.ok, r.value])).toEqual([
      ['token', true, 'tok_1'],
      ['user', true, '{"id":7}'],
      ['first', true, 'a'],
      ['rid', true, 'req_9'],
      ['code', true, '200'],
    ]);
  });
  it('reports misses and skips disabled or unnamed rules', () => {
    const out = extractCaptures([c('jsonpath', '$.nope', 'x'), c('header', 'etag', 'e'), c('jsonpath', '$.a', 'off', false), c('jsonpath', '$.a', ' ')], res);
    expect(out).toEqual([
      { id: out[0].id, variable: 'x', ok: false, value: '', error: 'No match for $.nope' },
      { id: out[1].id, variable: 'e', ok: false, value: '', error: 'Header "etag" not present' },
    ]);
  });
  it('fails JSON captures on non-JSON bodies', () => {
    expect(extractCaptures([c('jsonpath', '$.a', 'a')], { ...res, body: '<html>' })[0]).toMatchObject({ ok: false, error: 'Response body is not JSON' });
  });
});
