import { describe, expect, it } from 'vitest';
import { DYNAMIC_VARIABLES, dynamicVariable, isDynamicVariable } from './dynamicVariables';
import { buildScope, EMPTY_SCOPE, isKnownVariable, resolveVariables } from './variableResolver';
import { GLOBAL_ENV_ID } from '../types/workspace';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('dynamic variables', () => {
  it('every built-in produces a non-empty string', () => {
    for (const d of DYNAMIC_VARIABLES) {
      expect(d.name.startsWith('$')).toBe(true);
      expect(d.generate()).not.toBe('');
    }
  });

  it('formats', () => {
    const gen = (n: string) => dynamicVariable(n)?.generate() ?? '';
    expect(gen('$guid')).toMatch(UUID);
    expect(gen('$randomUUID')).toMatch(UUID);
    expect(Math.abs(Number(gen('$timestamp')) - Date.now() / 1000)).toBeLessThan(5);
    const iso = gen('$isoTimestamp');
    expect(new Date(iso).toISOString()).toBe(iso);
    expect(gen('$randomEmail')).toMatch(/^[a-z]+\.[a-z]+\d+@example\.(com|org|net)$/);
    expect(gen('$randomBoolean')).toMatch(/^(true|false)$/);
    expect(gen('$randomIP')).toMatch(/^\d{1,3}(\.\d{1,3}){3}$/);
    expect(gen('$randomPrice')).toMatch(/^\d+\.\d{2}$/);
    for (let i = 0; i < 200; i++) {
      const n = Number(gen('$randomInt'));
      expect(Number.isInteger(n) && n >= 0 && n <= 1000).toBe(true);
    }
    expect(new Date(gen('$randomDatePast')).getTime()).toBeLessThan(Date.now());
    expect(new Date(gen('$randomDateFuture')).getTime()).toBeGreaterThan(Date.now());
  });

  it('resolves to a fresh value per occurrence and is never reported unresolved', () => {
    const out = resolveVariables('{{$guid}}/{{ $guid }}', EMPTY_SCOPE);
    const [a, b] = out.value.split('/');
    expect(a).toMatch(UUID);
    expect(b).toMatch(UUID);
    expect(a).not.toBe(b);
    expect(out.unresolved).toEqual([]);
  });

  it('works inside other variables', () => {
    const scope = buildScope(
      [{ id: GLOBAL_ENV_ID, name: 'Global', color: '', sortOrder: 0, createdAt: 0, updatedAt: 0,
        variables: [{ id: '1', key: 'orderRef', value: 'ord-{{$randomInt}}', enabled: true, isSecret: false }] }],
      null,
    );
    expect(resolveVariables('{{orderRef}}', scope).value).toMatch(/^ord-\d+$/);
  });

  it('an environment variable with the same name wins', () => {
    const scope = buildScope(
      [{ id: GLOBAL_ENV_ID, name: 'Global', color: '', sortOrder: 0, createdAt: 0, updatedAt: 0,
        variables: [{ id: '1', key: '$timestamp', value: 'fixed', enabled: true, isSecret: false }] }],
      null,
    );
    expect(resolveVariables('{{$timestamp}}', scope).value).toBe('fixed');
  });

  it('unknown $names stay unresolved', () => {
    expect(isDynamicVariable('$nope')).toBe(false);
    expect(isKnownVariable('$nope', EMPTY_SCOPE)).toBe(false);
    expect(isKnownVariable('$uuidx', EMPTY_SCOPE)).toBe(false);
    expect(isKnownVariable('$guid', EMPTY_SCOPE)).toBe(true);
    expect(resolveVariables('{{$nope}}', EMPTY_SCOPE)).toEqual({ value: '{{$nope}}', unresolved: ['$nope'] });
  });
});
