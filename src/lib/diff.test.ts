import { describe, expect, it } from 'vitest';
import { diffLines, diffStats, normalizeForDiff } from './diff';

const render = (s: string, t: string) => diffLines(s, t).map((l) => `${l.op === 'equal' ? ' ' : l.op === 'add' ? '+' : '-'}${l.text}`);

describe('diffLines', () => {
  it('produces a minimal line diff with line numbers', () => {
    const lines = diffLines('a\nb\nc\nd', 'a\nc\nd\ne');
    expect(lines.map((l) => [l.op, l.text, l.a, l.b])).toEqual([
      ['equal', 'a', 1, 1],
      ['del', 'b', 2, undefined],
      ['equal', 'c', 3, 2],
      ['equal', 'd', 4, 3],
      ['add', 'e', undefined, 4],
    ]);
    expect(diffStats(lines)).toEqual({ added: 1, removed: 1 });
  });
  it('handles empty sides and identical input', () => {
    expect(render('', 'x\ny')).toEqual(['+x', '+y']);
    expect(render('x', '')).toEqual(['-x']);
    expect(render('same', 'same')).toEqual([' same']);
    expect(diffLines('', '')).toEqual([]);
  });
  it('replaces changed lines as del + add', () => {
    expect(render('{\n  "id": 1\n}', '{\n  "id": 2\n}')).toEqual(['{', '-  "id": 1', '+  "id": 2', '}'].map((l) => (l.startsWith('-') || l.startsWith('+') ? l : ` ${l}`)));
  });
  it('scales to a few thousand lines', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n');
    const b = a.replace('line 1500', 'changed');
    expect(diffStats(diffLines(a, b))).toEqual({ added: 1, removed: 1 });
  });
});

describe('diffLines limits', () => {
  it('falls back to a coarse diff when inputs differ completely', () => {
    const a = Array.from({ length: 5000 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 5000 }, (_, i) => `b${i}`).join('\n');
    expect(diffStats(diffLines(a, b))).toEqual({ added: 5000, removed: 5000 });
  });
});

describe('normalizeForDiff', () => {
  it('pretty-prints JSON and leaves text alone', () => {
    expect(normalizeForDiff('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(normalizeForDiff('<p>')).toBe('<p>');
  });
});
