import type { HttpResponsePayload } from '../types/http';
import type { Capture, CaptureResult } from '../types/assertions';
import { JsonQueryError, queryJson } from './jsonQuery';

function asText(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/** Extracts capture values from a response (first match for JSON paths). Disabled or unnamed rules are skipped. */
export function extractCaptures(captures: Capture[], res: HttpResponsePayload): CaptureResult[] {
  const active = captures.filter((c) => c.enabled && c.variable.trim());
  if (!active.length) return [];
  let parsed: { ok: boolean; value: unknown } | null = null;
  const body = () => {
    if (!parsed) {
      try {
        parsed = { ok: !res.isBase64, value: res.isBase64 ? null : JSON.parse(res.body) };
      } catch {
        parsed = { ok: false, value: null };
      }
    }
    return parsed;
  };

  return active.map((c) => {
    const base = { id: c.id, variable: c.variable.trim() };
    switch (c.source) {
      case 'status':
        return { ...base, ok: true, value: String(res.status) };
      case 'header': {
        const name = c.path.trim().toLowerCase();
        const values = res.headers.filter((h) => h.key.toLowerCase() === name).map((h) => h.value);
        return values.length
          ? { ...base, ok: true, value: values.join(', ') }
          : { ...base, ok: false, value: '', error: `Header "${c.path.trim()}" not present` };
      }
      case 'jsonpath': {
        const b = body();
        if (!b.ok) return { ...base, ok: false, value: '', error: 'Response body is not JSON' };
        try {
          const matches = queryJson(b.value, c.path.trim() || '$');
          if (!matches.length) return { ...base, ok: false, value: '', error: `No match for ${c.path.trim()}` };
          return { ...base, ok: true, value: asText(matches[0]) };
        } catch (e) {
          return { ...base, ok: false, value: '', error: e instanceof JsonQueryError ? e.message : String(e) };
        }
      }
    }
  });
}
