import { describe, expect, it } from 'vitest';
import { assertUrlAllowed, BlockedAddressError, guardedLookup, isBlockedAddress, tokenMatches } from './security';

describe('isBlockedAddress', () => {
  it('blocks loopback, private, link-local/metadata, CGNAT and reserved ranges', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
  });
  it('allows public addresses', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });
});

describe('assertUrlAllowed / guardedLookup', () => {
  it('rejects literal private IPs and lets names through to the lookup', () => {
    expect(() => assertUrlAllowed('http://127.0.0.1:8080/x')).toThrow(BlockedAddressError);
    expect(() => assertUrlAllowed('http://[::1]/x')).toThrow(BlockedAddressError);
    expect(() => assertUrlAllowed('https://example.com/x')).not.toThrow();
  });
  it('fails the lookup when a name resolves to a blocked address', async () => {
    const err = await new Promise<Error | null>((resolve) => guardedLookup('localhost', {}, (e) => resolve(e)));
    expect(err).toBeInstanceOf(BlockedAddressError);
  });
});

describe('tokenMatches', () => {
  it('compares in constant time and rejects missing / different tokens', () => {
    expect(tokenMatches('s3cret', 's3cret')).toBe(true);
    expect(tokenMatches('s3cret', 's3cre')).toBe(false);
    expect(tokenMatches('s3cret', undefined)).toBe(false);
  });
});
