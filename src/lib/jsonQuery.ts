/**
 * JSONPath subset for filtering responses:
 * `$`, `.key`, `['key']`, `[0]`, `[-1]`, `[*]`, `.*`, `..key` (recursive), `[0:3]` (slice).
 * Returns every match (possibly none).
 */
type Step =
  | { kind: 'key'; key: string }
  | { kind: 'index'; index: number }
  | { kind: 'wildcard' }
  | { kind: 'slice'; start?: number; end?: number }
  | { kind: 'descend'; key: string | null };

export class JsonQueryError extends Error {}

export function parseJsonPath(path: string): Step[] {
  const p = path.trim();
  if (!p.startsWith('$')) throw new JsonQueryError('Path must start with $');
  const steps: Step[] = [];
  let i = 1;
  const ident = /^[A-Za-z_$][\w$-]*/;
  while (i < p.length) {
    const rest = p.slice(i);
    let m: RegExpExecArray | null;
    if (rest.startsWith('..')) {
      const after = rest.slice(2);
      if (after.startsWith('*')) {
        steps.push({ kind: 'descend', key: null });
        i += 3;
      } else if ((m = ident.exec(after))) {
        steps.push({ kind: 'descend', key: m[0] });
        i += 2 + m[0].length;
      } else throw new JsonQueryError(`Invalid path near "${rest}"`);
    } else if (rest.startsWith('.*')) {
      steps.push({ kind: 'wildcard' });
      i += 2;
    } else if (rest.startsWith('.') && (m = ident.exec(rest.slice(1)))) {
      steps.push({ kind: 'key', key: m[0] });
      i += 1 + m[0].length;
    } else if ((m = /^\[\s*\*\s*\]/.exec(rest))) {
      steps.push({ kind: 'wildcard' });
      i += m[0].length;
    } else if ((m = /^\[\s*(-?\d+)\s*\]/.exec(rest))) {
      steps.push({ kind: 'index', index: Number(m[1]) });
      i += m[0].length;
    } else if ((m = /^\[\s*(-?\d*)\s*:\s*(-?\d*)\s*\]/.exec(rest))) {
      steps.push({ kind: 'slice', start: m[1] === '' ? undefined : Number(m[1]), end: m[2] === '' ? undefined : Number(m[2]) });
      i += m[0].length;
    } else if ((m = /^\[\s*'([^']*)'\s*\]/.exec(rest)) || (m = /^\[\s*"([^"]*)"\s*\]/.exec(rest))) {
      steps.push({ kind: 'key', key: m[1] });
      i += m[0].length;
    } else {
      throw new JsonQueryError(`Invalid path near "${rest}"`);
    }
  }
  return steps;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function children(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (isObj(v)) return Object.values(v);
  return [];
}

function descendants(v: unknown, out: unknown[] = []): unknown[] {
  out.push(v);
  for (const c of children(v)) descendants(c, out);
  return out;
}

export function queryJson(root: unknown, path: string): unknown[] {
  let current: unknown[] = [root];
  for (const step of parseJsonPath(path)) {
    const next: unknown[] = [];
    for (const v of current) {
      switch (step.kind) {
        case 'key':
          if (isObj(v) && Object.prototype.hasOwnProperty.call(v, step.key)) next.push(v[step.key]);
          break;
        case 'index':
          if (Array.isArray(v)) {
            const idx = step.index < 0 ? v.length + step.index : step.index;
            if (idx >= 0 && idx < v.length) next.push(v[idx]);
          }
          break;
        case 'wildcard':
          next.push(...children(v));
          break;
        case 'slice':
          if (Array.isArray(v)) next.push(...v.slice(step.start, step.end));
          break;
        case 'descend':
          for (const d of descendants(v)) {
            if (step.key === null) next.push(...children(d));
            else if (isObj(d) && Object.prototype.hasOwnProperty.call(d, step.key)) next.push(d[step.key]);
          }
          break;
      }
    }
    current = next;
  }
  return current;
}

/** True when the path can only ever produce a single value (no wildcard/slice/descend). */
export function isSingularPath(path: string): boolean {
  return parseJsonPath(path).every((s) => s.kind === 'key' || s.kind === 'index');
}
