import type { HttpResponsePayload } from '../types/http';
import { OPERATOR_LABELS, SOURCE_LABELS, type Assertion, type AssertionResult, type TestRun } from '../types/assertions';

const MISSING = Symbol('missing');
type Value = unknown | typeof MISSING;

/** Minimal JSON path: `$`, `.key`, `['key']` / `["key"]`, `[0]`. Returns MISSING when a step doesn't exist. */
export function evalJsonPath(root: unknown, path: string): Value {
  const p = path.trim();
  if (!p.startsWith('$')) throw new Error(`JSON path must start with $: ${path}`);
  const steps: Array<string | number> = [];
  const re = /\.([A-Za-z_$][\w$-]*)|\[(\d+)\]|\[\s*'([^']*)'\s*\]|\[\s*"([^"]*)"\s*\]/gy;
  re.lastIndex = 1;
  while (re.lastIndex < p.length) {
    const m = re.exec(p);
    if (!m) throw new Error(`Invalid JSON path: ${path}`);
    steps.push(m[1] ?? (m[2] !== undefined ? Number(m[2]) : (m[3] ?? m[4])));
  }
  let cur: unknown = root;
  for (const s of steps) {
    if (cur === null || typeof cur !== 'object') return MISSING;
    if (typeof s === 'number') {
      if (!Array.isArray(cur) || s >= cur.length) return MISSING;
      cur = cur[s];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, s)) return MISSING;
      cur = (cur as Record<string, unknown>)[s];
    }
  }
  return cur;
}

function display(v: Value): string {
  if (v === MISSING) return 'undefined';
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}

function toNumber(s: string): number {
  return Number(s.replace(/[,_\s]/g, '').replace(/ms$/i, ''));
}

function compare(op: Assertion['operator'], actual: Value, expectedRaw: string): boolean {
  const expected = expectedRaw.trim();
  switch (op) {
    case 'exists':
      return actual !== MISSING && actual !== undefined;
    case 'equals':
      if (actual === MISSING) return false;
      if (typeof actual === 'string') return actual === expected;
      return display(actual) === expected || String(actual) === expected;
    case 'contains':
      if (actual === MISSING) return false;
      if (Array.isArray(actual)) return actual.some((x) => display(x) === expected);
      return display(actual).toLowerCase().includes(expected.toLowerCase());
    case 'less_than': {
      const a = typeof actual === 'number' ? actual : toNumber(display(actual));
      const e = toNumber(expected);
      return Number.isFinite(a) && Number.isFinite(e) && a < e;
    }
  }
}

function subject(a: Assertion): string {
  if (a.source === 'jsonpath') return a.path.trim() || '$';
  if (a.source === 'header') return `Header ${a.path.trim()}`;
  return SOURCE_LABELS[a.source];
}

function expectedText(a: Assertion): string {
  if (a.operator === 'exists') return 'exists';
  const unit = a.source === 'time' && /^\s*[\d.,_]+\s*$/.test(a.expected) ? ' ms' : '';
  return `${OPERATOR_LABELS[a.operator]} ${a.expected.trim()}${unit}`;
}

export function evaluateAssertion(a: Assertion, res: HttpResponsePayload, parsedBody: { ok: boolean; value: unknown }): AssertionResult {
  const base = { id: a.id, label: `${subject(a)} ${expectedText(a)}`, expectedText: expectedText(a) };
  let actual: Value;
  let actualText: string;
  try {
    switch (a.source) {
      case 'status':
        actual = res.status;
        actualText = String(res.status);
        break;
      case 'time':
        actual = res.timeMs;
        actualText = `${res.timeMs} ms`;
        break;
      case 'header': {
        const name = a.path.trim().toLowerCase();
        const values = res.headers.filter((h) => h.key.toLowerCase() === name).map((h) => h.value);
        actual = values.length ? values.join(', ') : MISSING;
        actualText = values.length ? values.join(', ') : 'header not present';
        break;
      }
      case 'jsonpath':
        if (!parsedBody.ok) return { ...base, pass: false, actualText: 'response body is not JSON' };
        actual = evalJsonPath(parsedBody.value, a.path || '$');
        actualText = actual === MISSING ? 'undefined' : display(actual);
        break;
    }
  } catch (e) {
    return { ...base, pass: false, actualText: e instanceof Error ? e.message : String(e) };
  }
  return { ...base, pass: compare(a.operator, actual, a.expected), actualText };
}

/** Runs all enabled assertions against a response. */
/**
 * Evaluates the enabled assertions. `resolve` (optional) expands `{{variables}}` in the path and
 * expected value first, so data-driven runs can compare against a per-row value.
 */
export function runAssertions(assertions: Assertion[], res: HttpResponsePayload, resolve?: (text: string) => string): TestRun | null {
  const enabled = assertions
    .filter((a) => a.enabled)
    .map((a) => (resolve ? { ...a, path: resolve(a.path), expected: resolve(a.expected) } : a));
  if (enabled.length === 0) return null;
  const started = performance.now();
  let parsed: { ok: boolean; value: unknown } = { ok: false, value: null };
  if (enabled.some((a) => a.source === 'jsonpath') && !res.isBase64) {
    try {
      parsed = { ok: true, value: JSON.parse(res.body) };
    } catch {
      parsed = { ok: false, value: null };
    }
  }
  const results = enabled.map((a) => evaluateAssertion(a, res, parsed));
  const passed = results.filter((r) => r.pass).length;
  return { results, passed, failed: results.length - passed, durationMs: Math.max(0, Math.round(performance.now() - started)) };
}
