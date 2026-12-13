import { describe, expect, it } from 'vitest';
import { CurlParseError, parseCurl, shellQuote, tokenizeShell, toCurl } from './curlParser';
import { prepareRequest } from './requestBuilder';
import { EMPTY_SCOPE } from './variableResolver';
import { DEFAULT_SETTINGS } from '../types/workspace';

const headersOf = (c: ReturnType<typeof parseCurl>) =>
  c.request.headers.filter((h) => h.key !== '').map((h) => [h.key, h.value]);

/** Shape of Chrome DevTools → Copy as cURL (bash), including $'…' quoting and cookies. */
const DEVTOOLS = String.raw`curl 'https://api.acme-shop.dev/api/v2/orders?include=items&page=2' \
  -H 'accept: application/json, text/plain, */*' \
  -H 'accept-language: tr-TR,tr;q=0.9,en-US;q=0.8' \
  -H 'authorization: Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc' \
  -H 'content-type: application/json' \
  -b 'session=abc123; theme=dark' \
  -H 'origin: https://shop.acme.dev' \
  -H 'sec-ch-ua: "Chromium";v="131", "Not_A Brand";v="24"' \
  -H 'user-agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' \
  --data-raw $'{"customerId":"cus_918","note":"it\'s a gift\\nwrap it","currency":"TRY","items":[{"sku":"A-1","qty":2}]}' \
  --compressed`;

describe('tokenizeShell', () => {
  it('handles quotes, escapes and continuations', () => {
    expect(tokenizeShell(`curl 'a b' "c \\"d\\"" e\\ f $'g\\nh' \\\n -X`)).toEqual(['curl', 'a b', 'c "d"', 'e f', 'g\nh', '-X']);
  });
  it('joins adjacent quoted pieces', () => {
    expect(tokenizeShell(`'a'"b"c`)).toEqual(['abc']);
  });
  it('reports unterminated quotes', () => {
    expect(() => tokenizeShell(`curl "abc`)).toThrow('Unterminated " quote');
    expect(() => tokenizeShell(`curl 'abc`)).toThrow("Unterminated ' quote");
  });
});

describe('parseCurl', () => {
  it('parses a DevTools "Copy as cURL" command', () => {
    const c = parseCurl(DEVTOOLS);
    expect(c.request.method).toBe('POST');
    expect(c.request.url).toBe('https://api.acme-shop.dev/api/v2/orders?include=items&page=2');
    expect(c.request.params.filter((p) => p.key).map((p) => [p.key, p.value])).toEqual([['include', 'items'], ['page', '2']]);
    expect(headersOf(c)).toContainEqual(['sec-ch-ua', '"Chromium";v="131", "Not_A Brand";v="24"']);
    expect(headersOf(c)).toContainEqual(['Cookie', 'session=abc123; theme=dark']);
    expect(c.request.bodyMode).toBe('json');
    expect(JSON.parse(c.request.body)).toEqual({
      customerId: 'cus_918',
      note: "it's a gift\nwrap it",
      currency: 'TRY',
      items: [{ sku: 'A-1', qty: 2 }],
    });
    expect(c.summary).toEqual({ method: 'POST', url: c.request.url, headerCount: 8, bodyType: 'JSON Body' });
  });

  it('handles -X, combined short flags, --url and = syntax', () => {
    const c = parseCurl(`curl -sSL -XPUT --url=https://x.test/a -HAccept:text/plain`);
    expect([c.request.method, c.request.url]).toEqual(['PUT', 'https://x.test/a']);
    expect(headersOf(c)).toEqual([['Accept', 'text/plain']]);
  });

  it('defaults to POST with form body and content type for -d', () => {
    const c = parseCurl(`curl https://x.test -d a=1 -d b=2`);
    expect(c.request.method).toBe('POST');
    expect(c.request.body).toBe('a=1&b=2');
    expect(c.request.bodyMode).toBe('text');
    expect(headersOf(c)).toEqual([['Content-Type', 'application/x-www-form-urlencoded']]);
    expect(c.summary.bodyType).toBe('Form Body');
  });

  it('supports --json, -u, -G, -I, -k and --data-urlencode', () => {
    const j = parseCurl(`curl --json '{"a":1}' https://x.test`);
    expect([j.request.method, j.request.bodyMode]).toEqual(['POST', 'json']);
    expect(headersOf(j)).toEqual([['Content-Type', 'application/json'], ['Accept', 'application/json']]);

    const u = parseCurl(`curl -u 'ali:p@ss:word' https://x.test`);
    expect(u.request.auth).toMatchObject({ type: 'basic', username: 'ali', password: 'p@ss:word' });

    const g = parseCurl(`curl -G https://x.test/s?x=1 --data-urlencode 'q=a b&c'`);
    expect([g.request.method, g.request.url, g.request.body]).toEqual(['GET', 'https://x.test/s?x=1&q=a%20b%26c', '']);

    expect(parseCurl(`curl -I https://x.test`).request.method).toBe('HEAD');
    expect(parseCurl(`curl -k https://x.test`).request.verifySsl).toBe(false);
  });

  it('keeps {{variables}} intact', () => {
    const c = parseCurl(`curl '{{base_url}}/users' -H 'Authorization: Bearer {{token}}'`);
    expect(c.request.url).toBe('{{base_url}}/users');
    expect(headersOf(c)).toEqual([['Authorization', 'Bearer {{token}}']]);
  });

  it('reports design error messages', () => {
    const err = (s: string) => {
      try {
        parseCurl(s);
      } catch (e) {
        expect(e).toBeInstanceOf(CurlParseError);
        return (e as Error).message;
      }
      return 'no error';
    };
    expect(err('wget https://x.test')).toBe('Command must start with curl');
    expect(err('curl -H "Accept https://x.test')).toBe('Unterminated " quote');
    expect(err('curl -H nocolon https://x.test')).toBe('Malformed header: nocolon');
    expect(err('curl -X POST')).toBe('No URL found in command');
    expect(err('curl -X FETCH https://x.test')).toBe('Unsupported method: FETCH');
    expect(err('curl -F nokey https://x.test')).toBe('Malformed form field: nokey');
  });
});

describe('multipart (-F)', () => {
  it('parses text and file fields and round-trips', () => {
    const c = parseCurl(`curl https://x.test/upload -F 'title=Hello' -F 'doc=@/tmp/a b.pdf;type=application/pdf' --form-string 'raw=@literal'`);
    expect([c.request.method, c.request.bodyMode, c.summary.bodyType]).toEqual(['POST', 'form', 'Multipart Body']);
    const fields = (c.request.formFields ?? []).filter((f) => f.key);
    expect(fields.map((f) => [f.key, f.type, f.value, f.filePath, f.fileName, f.contentType])).toEqual([
      ['title', 'text', 'Hello', undefined, undefined, undefined],
      ['doc', 'file', '', '/tmp/a b.pdf', 'a b.pdf', 'application/pdf'],
      ['raw', 'text', '@literal', undefined, undefined, undefined],
    ]);
    const cmd = toCurl(prepareRequest(c.request, EMPTY_SCOPE, DEFAULT_SETTINGS));
    expect(cmd).toContain(`--form-string 'title=Hello'`);
    expect(cmd).toContain(`-F 'doc=@/tmp/a b.pdf;type=application/pdf'`);
    const again = parseCurl(cmd);
    expect((again.request.formFields ?? []).filter((f) => f.key).map((f) => [f.key, f.type])).toEqual([
      ['title', 'text'], ['doc', 'file'], ['raw', 'text'],
    ]);
  });
});

describe('toCurl', () => {
  it('quotes safely and round-trips through the parser', () => {
    const def = parseCurl(DEVTOOLS).request;
    const prepared = prepareRequest(def, EMPTY_SCOPE, DEFAULT_SETTINGS);
    const cmd = toCurl(prepared);
    expect(cmd.startsWith(`curl -X POST 'https://api.acme-shop.dev/api/v2/orders?include=items&page=2'`)).toBe(true);
    const again = parseCurl(cmd);
    expect(again.request.method).toBe('POST');
    expect(JSON.parse(again.request.body)).toEqual(JSON.parse(def.body));
    expect(headersOf(again)).toEqual(headersOf(parseCurl(DEVTOOLS)));
  });
  it('uses --head and --insecure', () => {
    expect(toCurl({ method: 'HEAD', url: 'https://x', headers: [], body: null, verifySsl: false })).toBe(
      `curl --head 'https://x' \\\n  --insecure`,
    );
    expect(shellQuote(`it's`)).toBe(`'it'\\''s'`);
  });
});
