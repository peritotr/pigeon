import { describe, expect, it } from 'vitest';
import { defaultAuth } from './requestModel';
import { formatClock, groupHistoryByDay } from './historyGroups';
import type { HistoryEntry } from '../types/workspace';

const at = (iso: string, id = iso): HistoryEntry => ({
  id, createdAt: new Date(iso).getTime(), status: 200, timeMs: 1, sizeBytes: 1, error: null,
  request: { method: 'GET', url: 'u', params: [], headers: [], bodyMode: 'none', body: '', auth: defaultAuth(), tests: [] },
});

describe('groupHistoryByDay', () => {
  it('labels today, yesterday and older days', () => {
    const now = new Date('2026-12-11T15:00:00');
    const groups = groupHistoryByDay(
      [at('2026-12-11T10:00:00'), at('2026-12-11T09:00:00'), at('2026-12-10T23:59:00'), at('2026-11-02T08:00:00'), at('2025-11-02T08:00:00')],
      now,
    );
    expect(groups.map((g) => [g.label, g.entries.length])).toEqual([
      ['TODAY', 2],
      ['YESTERDAY', 1],
      ['NOV 2', 1],
      ['NOV 2, 2025', 1],
    ]);
  });
});

describe('formatClock', () => {
  it('pads hours and minutes', () => {
    expect(formatClock(new Date('2026-12-11T09:05:00').getTime())).toBe('09:05');
  });
});
