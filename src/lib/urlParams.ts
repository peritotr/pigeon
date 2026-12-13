import type { KeyValueRow } from '../types/http';

let counter = 0;
export function newRowId(): string {
  counter += 1;
  return `row_${Date.now().toString(36)}_${counter}`;
}

export function emptyRow(): KeyValueRow {
  return { id: newRowId(), key: '', value: '', enabled: true };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** Encode while keeping {{variables}} readable. */
function encodePart(s: string): string {
  return s
    .split(/(\{\{[^}]*\}\})/g)
    .map((chunk) => (/^\{\{[^}]*\}\}$/.test(chunk) ? chunk : encodeURIComponent(chunk)))
    .join('');
}

export function splitUrl(url: string): { base: string; query: string; hash: string } {
  const hashIdx = url.indexOf('#');
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
  const noHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const qIdx = noHash.indexOf('?');
  if (qIdx < 0) return { base: noHash, query: '', hash };
  return { base: noHash.slice(0, qIdx), query: noHash.slice(qIdx + 1), hash };
}

/**
 * URL -> rows. Disabled rows from `previous` are kept (they aren't in the URL);
 * enabled rows reuse previous ids by position to keep React keys stable.
 */
export function parseParamsFromUrl(url: string, previous: KeyValueRow[] = []): KeyValueRow[] {
  const { query } = splitUrl(url);
  const prevEnabled = previous.filter((r) => r.enabled);
  const parsed: KeyValueRow[] = query
    ? query
        .split('&')
        .filter((p) => p.length > 0)
        .map((pair, i) => {
          const eq = pair.indexOf('=');
          const key = safeDecode(eq >= 0 ? pair.slice(0, eq) : pair);
          const value = eq >= 0 ? safeDecode(pair.slice(eq + 1)) : '';
          return { id: prevEnabled[i]?.id ?? newRowId(), key, value, enabled: true };
        })
    : [];
  // Re-insert disabled rows at their original relative positions.
  const result: KeyValueRow[] = [];
  let p = 0;
  for (const row of previous) {
    if (!row.enabled) result.push(row);
    else if (p < parsed.length) result.push(parsed[p++]);
  }
  while (p < parsed.length) result.push(parsed[p++]);
  return result;
}

/** rows -> URL (only enabled rows with a key or value are written). */
export function buildUrlWithParams(url: string, rows: KeyValueRow[]): string {
  const { base, hash } = splitUrl(url);
  const query = rows
    .filter((r) => r.enabled && (r.key !== '' || r.value !== ''))
    .map((r) => (r.value === '' ? encodePart(r.key) : `${encodePart(r.key)}=${encodePart(r.value)}`))
    .join('&');
  return `${base}${query ? `?${query}` : ''}${hash}`;
}

export function rowsToRecord(rows: KeyValueRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    if (r.enabled && r.key.trim() !== '') out[r.key.trim()] = r.value;
  }
  return out;
}
