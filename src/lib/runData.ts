import type { VariableScope } from './variableResolver';

/**
 * Data file for data-driven runs: every row is one iteration, every column a variable.
 * CSV needs a header row; JSON is an array of flat objects (nested values become JSON text).
 */
export interface RunData {
  columns: string[];
  rows: Array<Record<string, string>>;
}

/** Iterations above this are refused; it keeps a typo like 100000 from flooding an API. */
export const MAX_ITERATIONS = 10_000;

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF/LF line ends, optional BOM. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (ch === '\r' && src[i + 1] === '\n') i++;
    } else field += ch;
    i++;
  }
  if (quoted) throw new Error('CSV has an unclosed quote');
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  // Blank lines are not rows.
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

function fromCsv(text: string): RunData {
  const [header, ...body] = parseCsv(text);
  if (!header) throw new Error('The data file is empty');
  const columns = header.map((h) => h.trim());
  if (columns.some((c) => !c)) throw new Error('Every CSV column needs a name in the header row');
  const dup = columns.find((c, i) => columns.indexOf(c) !== i);
  if (dup) throw new Error(`Column "${dup}" appears twice in the header row`);
  const rows = body.map((cells, n) => {
    if (cells.length > columns.length) throw new Error(`Row ${n + 2} has ${cells.length} values but the header has ${columns.length} columns`);
    return Object.fromEntries(columns.map((c, i) => [c, cells[i] ?? '']));
  });
  return { columns, rows };
}

const asText = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function fromJson(text: string): RunData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!Array.isArray(parsed)) throw new Error('A JSON data file must be an array of objects, e.g. [{"id": 1}, {"id": 2}]');
  const columns: string[] = [];
  const rows = parsed.map((item, n) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Item ${n + 1} is not an object`);
    const row: Record<string, string> = {};
    for (const [k, v] of Object.entries(item)) {
      const key = k.trim();
      if (!key) continue;
      if (!columns.includes(key)) columns.push(key);
      row[key] = asText(v);
    }
    return row;
  });
  return { columns, rows };
}

/** Parses by content: JSON when it starts with `[` or `{`, CSV otherwise. Throws with a readable message. */
export function parseRunData(text: string): RunData {
  const trimmed = text.replace(/^﻿/, '').trimStart();
  const data = trimmed.startsWith('[') || trimmed.startsWith('{') ? fromJson(trimmed) : fromCsv(text);
  if (!data.rows.length) throw new Error('The data file has no rows');
  if (data.rows.length > MAX_ITERATIONS) throw new Error(`The data file has ${data.rows.length} rows; the limit is ${MAX_ITERATIONS}`);
  return data;
}

/** Iterations to run: the requested count, else one per data row, else 1. */
export function iterationCount(requested: number | undefined, data: RunData | null | undefined): number {
  const n = requested && requested > 0 ? Math.floor(requested) : (data?.rows.length ?? 1);
  return Math.min(Math.max(n, 1), MAX_ITERATIONS);
}

/** Row for iteration `i` (0-based). When there are more iterations than rows the last row repeats. */
export function rowFor(data: RunData | null | undefined, i: number): Record<string, string> | undefined {
  if (!data?.rows.length) return undefined;
  return data.rows[Math.min(i, data.rows.length - 1)];
}

/** Data values override the environment for that iteration (same order as Postman). */
export function withDataRow(scope: VariableScope, data: RunData | null | undefined, iteration: number): VariableScope {
  if (!data?.rows.length) return scope;
  const index = Math.min(iteration, data.rows.length - 1);
  const out = new Map(scope);
  for (const [name, value] of Object.entries(data.rows[index])) out.set(name, { name, value, source: `Data row ${index + 1}`, isSecret: false });
  return out;
}
