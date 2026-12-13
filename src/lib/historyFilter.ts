import type { HistoryEntry } from '../types/workspace';

/**
 * History search syntax. Terms are space separated and must all match (AND); a term is either
 * free text (matched against URL, method and error text) or a `key:value` filter:
 *
 *   method:get,post     status:2xx | 404 | 4xx,5xx | err | >=400 | <300
 *   host:api.example    time:>500 | time:>1s | time:<200ms
 *   since:30m | 2h | 7d | today | yesterday
 *   body:"not found"    (searches the stored response body)
 *
 * Values may be quoted. A term with an unknown key is treated as free text.
 */

type Cmp = '>' | '>=' | '<' | '<=' | '=';

type Term =
  | { kind: 'text'; value: string }
  | { kind: 'method'; values: string[] }
  | { kind: 'status'; values: StatusMatcher[] }
  | { kind: 'host'; value: string }
  | { kind: 'time'; cmp: Cmp; ms: number }
  | { kind: 'since'; value: string }
  | { kind: 'body'; value: string };

type StatusMatcher = { type: 'class'; digit: number } | { type: 'exact'; code: number } | { type: 'err' } | { type: 'cmp'; cmp: Cmp; code: number };

export interface HistoryQuery {
  terms: Term[];
  /** True when the query has no terms (everything matches). */
  empty: boolean;
}

const KEY_ALIASES: Record<string, string> = { m: 'method', s: 'status', t: 'time', after: 'since' };

/** Splits on whitespace, keeping `"quoted values"` (also after `key:`) together. */
export function tokenize(input: string): string[] {
  const tokens: string[] = [];
  const re = /(?:[^\s"]+:)?"[^"]*"?|[^\s]+/g;
  for (const m of input.matchAll(re)) tokens.push(m[0]);
  return tokens;
}

function unquote(v: string): string {
  return v.replace(/^"/, '').replace(/"$/, '');
}

function parseCmp(v: string): { cmp: Cmp; rest: string } {
  const m = /^(>=|<=|>|<|=)?(.*)$/.exec(v) as RegExpExecArray;
  return { cmp: (m[1] as Cmp | undefined) ?? '=', rest: m[2] };
}

function compare(a: number, cmp: Cmp, b: number): boolean {
  switch (cmp) {
    case '>':
      return a > b;
    case '>=':
      return a >= b;
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    default:
      return a === b;
  }
}

function parseStatus(v: string): StatusMatcher | null {
  const s = v.toLowerCase();
  if (s === 'err' || s === 'error' || s === 'failed') return { type: 'err' };
  const cls = /^([1-5])xx$/.exec(s);
  if (cls) return { type: 'class', digit: Number(cls[1]) };
  const { cmp, rest } = parseCmp(s);
  if (!/^\d{3}$/.test(rest)) return null;
  return cmp === '=' ? { type: 'exact', code: Number(rest) } : { type: 'cmp', cmp, code: Number(rest) };
}

/** "500", "500ms", "1.5s" → milliseconds. */
function parseDuration(v: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(ms|s)?$/i.exec(v);
  if (!m) return null;
  return Number(m[1]) * (m[2]?.toLowerCase() === 's' ? 1000 : 1);
}

function parseTerm(token: string): Term {
  const colon = token.indexOf(':');
  if (colon > 0) {
    const rawKey = token.slice(0, colon).toLowerCase();
    const key = KEY_ALIASES[rawKey] ?? rawKey;
    const value = unquote(token.slice(colon + 1));
    if (value) {
      switch (key) {
        case 'method':
          return { kind: 'method', values: value.toUpperCase().split(',').filter(Boolean) };
        case 'status': {
          const values = value.split(',').map(parseStatus);
          if (values.every((x): x is StatusMatcher => x !== null)) return { kind: 'status', values };
          break;
        }
        case 'host':
          return { kind: 'host', value: value.toLowerCase() };
        case 'time': {
          const { cmp, rest } = parseCmp(value);
          const ms = parseDuration(rest);
          if (ms !== null) return { kind: 'time', cmp, ms };
          break;
        }
        case 'since':
          if (sinceCutoff(value, Date.now()) !== null) return { kind: 'since', value: value.toLowerCase() };
          break;
        case 'body':
          return { kind: 'body', value: value.toLowerCase() };
      }
    }
  }
  return { kind: 'text', value: unquote(token).toLowerCase() };
}

export function parseHistoryQuery(input: string): HistoryQuery {
  const terms = tokenize(input.trim()).map(parseTerm).filter((t) => t.kind !== 'text' || t.value !== '');
  return { terms, empty: terms.length === 0 };
}

/** Start of the window for `since:` values, or null if the value is not understood. */
export function sinceCutoff(value: string, now: number): number | null {
  const v = value.toLowerCase();
  if (v === 'today' || v === 'yesterday') {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    if (v === 'yesterday') d.setDate(d.getDate() - 1);
    return d.getTime();
  }
  const m = /^(\d+)(m|h|d|w)$/.exec(v);
  if (!m) return null;
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2] as 'm' | 'h' | 'd' | 'w'];
  return now - Number(m[1]) * unit;
}

function hostOf(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url);
  return (m ? m[1] : url.split(/[/?#]/)[0]).toLowerCase();
}

function statusMatches(entry: HistoryEntry, m: StatusMatcher): boolean {
  if (m.type === 'err') return entry.status === null || entry.error !== null;
  if (entry.status === null) return false;
  if (m.type === 'class') return Math.floor(entry.status / 100) === m.digit;
  if (m.type === 'exact') return entry.status === m.code;
  return compare(entry.status, m.cmp, m.code);
}

function termMatches(entry: HistoryEntry, term: Term, now: number): boolean {
  switch (term.kind) {
    case 'text':
      return (
        entry.request.url.toLowerCase().includes(term.value) ||
        entry.request.method.toLowerCase() === term.value ||
        (entry.error?.toLowerCase().includes(term.value) ?? false)
      );
    case 'method':
      return term.values.includes(entry.request.method);
    case 'status':
      return term.values.some((m) => statusMatches(entry, m));
    case 'host':
      return hostOf(entry.request.url).includes(term.value);
    case 'time':
      return entry.timeMs !== null && compare(entry.timeMs, term.cmp, term.ms);
    case 'since': {
      const cutoff = sinceCutoff(term.value, now);
      return cutoff === null || entry.createdAt >= cutoff;
    }
    case 'body': {
      const r = entry.response;
      return !!r && !r.isBase64 && r.body.toLowerCase().includes(term.value);
    }
  }
}

export function matchesHistory(entry: HistoryEntry, query: HistoryQuery, now: number = Date.now()): boolean {
  return query.terms.every((t) => termMatches(entry, t, now));
}

export function filterHistory(entries: HistoryEntry[], input: string, now: number = Date.now()): HistoryEntry[] {
  const query = parseHistoryQuery(input);
  return query.empty ? entries : entries.filter((e) => matchesHistory(e, query, now));
}

/** Status values currently selected through `status:` terms (lower case, as typed). */
export function statusValues(input: string): string[] {
  return tokenize(input)
    .filter((t) => /^(status|s):/i.test(t))
    .flatMap((t) => unquote(t.slice(t.indexOf(':') + 1)).toLowerCase().split(','))
    .filter(Boolean);
}

/** Adds or removes one status value (e.g. "4xx", "err") while keeping the rest of the query. */
export function toggleStatusValue(input: string, value: string): string {
  const v = value.toLowerCase();
  const current = statusValues(input);
  const next = current.includes(v) ? current.filter((x) => x !== v) : [...current, v];
  const rest = tokenize(input).filter((t) => !/^(status|s):/i.test(t));
  if (next.length) rest.push(`status:${next.join(',')}`);
  return rest.join(' ');
}
