/// <reference types="node" />
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { amzDate, awsEncode, signAwsV4 } from './awsSigV4';
import { digestAuthorization, parseDigestChallenge } from './digestAuth';

const CRED = { accessKey: 'AKIDEXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service' };
const NOW = new Date(Date.UTC(2015, 7, 30, 12, 36, 0));
const auth = (h: Array<[string, string]>) => h.find(([k]) => k === 'Authorization')?.[1];

describe('AWS Signature v4 (AWS test suite vectors)', () => {
  it('get-vanilla', () => {
    const h = signAwsV4({ method: 'GET', url: 'https://example.amazonaws.com/', headers: [], body: null }, CRED, NOW);
    expect(h).toContainEqual(['X-Amz-Date', '20150830T123600Z']);
    expect(auth(h)).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
    );
  });
  it('get-vanilla-query-order-key-case', () => {
    const h = signAwsV4({ method: 'GET', url: 'https://example.amazonaws.com/?Param2=value2&Param1=value1', headers: [], body: null }, CRED, NOW);
    expect(auth(h)).toContain('Signature=b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500');
  });
  it('post-x-www-form-urlencoded', () => {
    const h = signAwsV4(
      { method: 'POST', url: 'https://example.amazonaws.com/', headers: [['Content-Type', 'application/x-www-form-urlencoded']], body: 'Param1=value1' },
      CRED,
      NOW,
    );
    expect(auth(h)).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a',
    );
  });
  it('adds the session token and the S3 payload hash', () => {
    const h = signAwsV4({ method: 'PUT', url: 'https://bucket.s3.amazonaws.com/a b.txt', headers: [], body: 'hi' }, { ...CRED, service: 's3', sessionToken: 'tok' }, NOW);
    expect(h).toContainEqual(['X-Amz-Security-Token', 'tok']);
    expect(h).toContainEqual(['X-Amz-Content-Sha256', createHash('sha256').update('hi').digest('hex')]);
    expect(auth(h)).toContain('SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token');
    const unsigned = signAwsV4({ method: 'PUT', url: 'https://bucket.s3.amazonaws.com/f', headers: [], body: null, unsignedPayload: true }, { ...CRED, service: 's3' }, NOW);
    expect(unsigned).toContainEqual(['X-Amz-Content-Sha256', 'UNSIGNED-PAYLOAD']);
  });
  it('helpers', () => {
    expect(amzDate(NOW)).toBe('20150830T123600Z');
    expect(awsEncode("a b!'()*~")).toBe('a%20b%21%27%28%29%2A~');
  });
});

describe('Digest auth', () => {
  it('RFC 2617 § 3.5 example (MD5, qop=auth)', () => {
    const c = parseDigestChallenge('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"');
    expect(c).toMatchObject({ realm: 'testrealm@host.com', nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093', algorithm: 'MD5' });
    const h = digestAuthorization(c!, { username: 'Mufasa', password: 'Circle Of Life' }, 'GET', 'http://www.nowhere.org/dir/index.html', '0a4f113b');
    expect(h).toContain('response="6629fae49393a05397450978507c4ef1"');
    expect(h).toContain('uri="/dir/index.html"');
    expect(h).toContain('qop=auth, nc=00000001, cnonce="0a4f113b"');
    expect(h).toContain('opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  });
  it('RFC 7616 § 3.9.1 example (SHA-256)', () => {
    const c = parseDigestChallenge('Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=SHA-256, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"');
    const h = digestAuthorization(c!, { username: 'Mufasa', password: 'Circle of Life' }, 'GET', 'http://www.example.org/dir/index.html', 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ');
    expect(h).toContain('response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"');
  });
  it('ignores other schemes and rejects unsupported algorithms', () => {
    expect(parseDigestChallenge('Basic realm="x"')).toBeNull();
    expect(() => digestAuthorization({ realm: '', nonce: 'n', algorithm: 'SHA-512-256' }, { username: 'a', password: 'b' }, 'GET', 'http://x/', 'c')).toThrow(/not supported/);
  });
});
