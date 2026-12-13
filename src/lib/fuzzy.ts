/**
 * Scores how well `query` matches `text` (higher is better, null = no match).
 * Prefix > word-start substring > substring > in-order subsequence.
 */
export function fuzzyScore(text: string, query: string): number | null {
  const q = query.trim().toLocaleLowerCase('en');
  if (!q) return 0;
  const t = text.toLocaleLowerCase('en');
  if (t.startsWith(q)) return 1000 - t.length;
  const idx = t.indexOf(q);
  if (idx >= 0) {
    const wordStart = idx === 0 || /[\s/_\-.:]/.test(t[idx - 1]);
    return (wordStart ? 800 : 600) - idx;
  }
  // Subsequence: every query char appears in order; reward tight matches.
  let ti = 0;
  let gaps = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return null;
    gaps += found - ti;
    ti = found + 1;
  }
  return 300 - gaps;
}

/** Best score across several fields of an item. */
export function bestScore(fields: string[], query: string): number | null {
  let best: number | null = null;
  for (const f of fields) {
    const s = fuzzyScore(f, query);
    if (s !== null && (best === null || s > best)) best = s;
  }
  return best;
}
