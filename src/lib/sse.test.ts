import { describe, expect, it } from 'vitest';
import { SseParser } from './sse';

const parseAll = (chunks: string[]) => {
  const p = new SseParser();
  return [...chunks.flatMap((c) => p.push(c)), ...p.end()];
};

describe('SseParser', () => {
  it('parses events, types, ids, retry and multi-line data', () => {
    const events = parseAll(['retry: 3000\nid: 1\nevent: price\ndata: {"a":1}\n\n: keep-alive\n\ndata: line1\ndata: line2\n\n']);
    expect(events).toEqual([
      { event: 'price', data: '{"a":1}', id: '1', retry: 3000 },
      { event: 'message', data: 'line1\nline2', id: '1' },
    ]);
  });
  it('handles chunk boundaries anywhere, including inside CRLF', () => {
    const text = 'event: tick\r\ndata: 42\r\n\r\ndata: x\r\n\r\n';
    const expected = [{ event: 'tick', data: '42' }, { event: 'message', data: 'x' }];
    for (let cut = 1; cut < text.length; cut++) {
      expect(parseAll([text.slice(0, cut), text.slice(cut)]), `cut at ${cut}`).toEqual(expected);
    }
  });
  it('supports bare CR line endings, field-only lines and the no-space form', () => {
    expect(parseAll(['data:a\rdata\r\r'])).toEqual([{ event: 'message', data: 'a\n' }]);
  });
  it('ignores blocks without data and flushes the last event on end()', () => {
    expect(parseAll(['event: x\n\n', 'data: tail'])).toEqual([{ event: 'message', data: 'tail' }]);
  });
});
