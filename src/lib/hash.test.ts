/// <reference types="node" />
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fromBase64, fromHex, hash, hmac, textBytes, toBase64, toHex, type HashAlgorithm } from './hash';

const ALGS: HashAlgorithm[] = ['sha256', 'sha1', 'md5'];

describe('hash', () => {
  it('matches node:crypto for many lengths (padding edges included)', () => {
    for (const alg of ALGS) {
      for (const len of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 1000]) {
        const data = randomBytes(len);
        expect(toHex(hash(alg, data)), `${alg} ${len}`).toBe(createHash(alg).update(data).digest('hex'));
      }
    }
  });
  it('known vectors', () => {
    expect(toHex(hash('sha256', textBytes('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(toHex(hash('md5', textBytes('')))).toBe('d41d8cd98f00b204e9800998ecf8427e');
  });
  it('hmac matches node:crypto, including keys longer than a block', () => {
    for (const alg of ALGS) {
      for (const keyLen of [0, 16, 64, 100]) {
        const key = randomBytes(keyLen);
        const data = randomBytes(77);
        expect(toHex(hmac(alg, key, data))).toBe(createHmac(alg, key).update(data).digest('hex'));
      }
    }
  });
  it('hex and base64 round trips', () => {
    const b = randomBytes(31);
    expect(toBase64(b)).toBe(Buffer.from(b).toString('base64'));
    expect(Buffer.from(fromBase64(Buffer.from(b).toString('base64'))).equals(b)).toBe(true);
    expect(Buffer.from(fromHex(toHex(b))).equals(b)).toBe(true);
    expect(() => fromHex('zz')).toThrow();
    expect(() => fromBase64('a$b')).toThrow();
  });
});