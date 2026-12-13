import type { HistoryEntry } from '../types/workspace';

export interface HistoryGroup {
  key: string;
  label: string;
  entries: HistoryEntry[];
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Groups newest-first entries by local calendar day: TODAY, YESTERDAY, then "DEC 9" / "DEC 9, 2025". */
export function groupHistoryByDay(entries: HistoryEntry[], now: Date = new Date()): HistoryGroup[] {
  const today = dayKey(now);
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yesterday = dayKey(y);
  const groups: HistoryGroup[] = [];
  for (const entry of entries) {
    const d = new Date(entry.createdAt);
    const key = dayKey(d);
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      const label =
        key === today
          ? 'TODAY'
          : key === yesterday
            ? 'YESTERDAY'
            : `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === now.getFullYear() ? '' : `, ${d.getFullYear()}`}`;
      group = { key, label, entries: [] };
      groups.push(group);
    }
    group.entries.push(entry);
  }
  return groups;
}

/** 24h "14:05" in local time. */
export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
