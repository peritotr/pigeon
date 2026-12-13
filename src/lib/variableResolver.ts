import { GLOBAL_ENV_ID, type Environment } from '../types/workspace';
import { dynamicVariable } from './dynamicVariables';

export interface ResolvedVariable {
  name: string;
  value: string;
  /** Environment the value came from (e.g. "Production" or "Global"). */
  source: string;
  isSecret: boolean;
}

/** name → variable. Active environment overrides Global; disabled or blank-named rows are ignored. */
export type VariableScope = ReadonlyMap<string, ResolvedVariable>;

export const EMPTY_SCOPE: VariableScope = new Map();

const VAR_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const MAX_DEPTH = 8;

export function buildScope(environments: Environment[], activeId: string | null): VariableScope {
  const scope = new Map<string, ResolvedVariable>();
  const add = (env: Environment | undefined, source: string) => {
    for (const v of env?.variables ?? []) {
      const name = v.key.trim();
      if (v.enabled && name) scope.set(name, { name, value: v.value, source, isSecret: v.isSecret });
    }
  };
  add(environments.find((e) => e.id === GLOBAL_ENV_ID), 'Global');
  const active = activeId ? environments.find((e) => e.id === activeId && e.id !== GLOBAL_ENV_ID) : undefined;
  add(active, active?.name ?? '');
  return scope;
}

export interface ResolveResult {
  value: string;
  /** Names that had no value (left as `{{name}}` in the output). */
  unresolved: string[];
}

/**
 * Replaces `{{name}}` occurrences. Values may reference other variables; cycles stop at MAX_DEPTH.
 * `{{$name}}` built-ins (see dynamicVariables.ts) generate a new value unless the scope defines that name.
 */
export function resolveVariables(text: string, scope: VariableScope): ResolveResult {
  const unresolved = new Set<string>();
  const walk = (input: string, depth: number, stack: string[]): string =>
    input.replace(VAR_RE, (match, rawName: string) => {
      const name = rawName.trim();
      const v = scope.get(name);
      if (!v) {
        const dyn = dynamicVariable(name);
        if (dyn) return dyn.generate(); // fresh value per occurrence
        unresolved.add(name);
        return match;
      }
      if (depth >= MAX_DEPTH || stack.includes(name)) return v.value; // cycle: stop expanding
      return walk(v.value, depth + 1, [...stack, name]);
    });
  const value = text.includes('{{') ? walk(text, 0, []) : text;
  return { value, unresolved: [...unresolved] };
}

/** True when `name` resolves: defined in the scope or a built-in dynamic variable. */
export function isKnownVariable(name: string, scope: VariableScope): boolean {
  return scope.has(name) || dynamicVariable(name) !== undefined;
}

export function resolveString(text: string, scope: VariableScope): string {
  return resolveVariables(text, scope).value;
}

export interface TextPart {
  text: string;
  /** Set for `{{name}}` tokens. */
  variable?: string;
  /** Character offset of this part in the original text. */
  start: number;
}

/** Splits text into plain and `{{variable}}` parts for highlighting. */
export function tokenizeVariables(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(VAR_RE)) {
    const start = m.index ?? 0;
    if (start > last) parts.push({ text: text.slice(last, start), start: last });
    parts.push({ text: m[0], variable: m[1].trim(), start });
    last = start + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), start: last });
  return parts;
}

/** The variable token covering `offset`, if any. */
export function variableAt(text: string, offset: number): TextPart | undefined {
  return tokenizeVariables(text).find((p) => p.variable && offset >= p.start && offset < p.start + p.text.length);
}

/** Masked display used for secret values: first 8 characters, then bullets. */
export function maskSecret(value: string): string {
  return value.length <= 8 ? '•'.repeat(Math.max(value.length, 8)) : `${value.slice(0, 8)}••••••••••••`;
}
