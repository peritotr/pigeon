import { describe, expect, it } from 'vitest';
import { blankRequest, nameFromUrl, normalizeRequest, toEditableRequest, toStoredRequest } from './requestModel';

describe('normalizeRequest', () => {
  it('ignores row ids and blank rows', () => {
    const a = toEditableRequest({ ...blankRequest(), headers: [{ id: '1', key: 'A', value: '1', enabled: true }] });
    const b = toEditableRequest(toStoredRequest(a));
    expect(a.headers[0].id).not.toBe(b.headers[0].id);
    expect(normalizeRequest(a)).toBe(normalizeRequest(b));
  });
  it('detects real changes', () => {
    const a = blankRequest('https://x.test');
    expect(normalizeRequest(a)).not.toBe(normalizeRequest({ ...a, method: 'POST' }));
    expect(normalizeRequest(a)).not.toBe(normalizeRequest({ ...a, headers: [{ ...a.headers[0], key: 'X' }] }));
  });
  it('ignores body text when body mode is none', () => {
    const a = blankRequest();
    expect(normalizeRequest(a)).toBe(normalizeRequest({ ...a, body: 'leftover' }));
  });
});

describe('toEditableRequest', () => {
  it('fills defaults for partial or corrupt data', () => {
    const r = toEditableRequest({ url: 'https://a', bodyMode: 'bogus' as never, params: 'x' as never });
    expect(r.method).toBe('GET');
    expect(r.bodyMode).toBe('none');
    expect(r.params).toHaveLength(1);
    expect(r.headers).toHaveLength(1);
  });
});

describe('nameFromUrl', () => {
  it('uses path, host or default', () => {
    expect(nameFromUrl('https://api.x.com/users/1?x=1')).toBe('/users/1');
    expect(nameFromUrl('https://api.x.com/')).toBe('api.x.com');
    expect(nameFromUrl('{{base}}/me')).toBe('/me');
    expect(nameFromUrl('  ')).toBe('Untitled Request');
  });
});
