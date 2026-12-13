import { describe, expect, it } from 'vitest';
import { bestScore, fuzzyScore } from './fuzzy';

describe('fuzzyScore', () => {
  it('ranks prefix > word-start > substring > subsequence', () => {
    const prefix = fuzzyScore('Create Order', 'cre')!;
    const word = fuzzyScore('Order Create', 'cre')!;
    const sub = fuzzyScore('Recreate', 'cre')!;
    const seq = fuzzyScore('Cancel Return Envelope', 'cre')!;
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(seq);
  });
  it('returns null when characters are missing and 0 for empty queries', () => {
    expect(fuzzyScore('Users', 'xyz')).toBeNull();
    expect(fuzzyScore('Users', '  ')).toBe(0);
  });
  it('is case-insensitive and ignores spaces in subsequence queries', () => {
    expect(fuzzyScore('Toggle Sidebar', 'tog side')).not.toBeNull();
  });
});

describe('bestScore', () => {
  it('uses the best matching field', () => {
    expect(bestScore(['List Users', 'GET', '/users'], 'get')).toBe(fuzzyScore('GET', 'get'));
    expect(bestScore(['a', 'b'], 'z')).toBeNull();
  });
});
