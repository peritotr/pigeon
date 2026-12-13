import { describe, expect, it } from 'vitest';
import { GLOBAL_ENV_ID, type Environment, type EnvVariable } from '../types/workspace';
import { buildScope, maskSecret, resolveVariables, tokenizeVariables, variableAt } from './variableResolver';

let n = 0;
const v = (key: string, value: string, extra: Partial<EnvVariable> = {}): EnvVariable => ({
  id: `v${++n}`, key, value, enabled: true, isSecret: false, ...extra,
});
const env = (id: string, name: string, variables: EnvVariable[]): Environment => ({
  id, name, color: '#fff', sortOrder: 0, variables, createdAt: 0, updatedAt: 0,
});

const envs = [
  env(GLOBAL_ENV_ID, 'Global', [v('base_url', 'https://global.test'), v('version', 'v1'), v('off', 'x', { enabled: false })]),
  env('prod', 'Production', [v('base_url', 'https://api.prod.test'), v('token', 'sk_live_123', { isSecret: true }), v('  ', 'blank')]),
  env('dev', 'Development', [v('base_url', 'http://localhost:3000')]),
];

describe('buildScope', () => {
  it('active environment overrides Global', () => {
    const scope = buildScope(envs, 'prod');
    expect(scope.get('base_url')).toMatchObject({ value: 'https://api.prod.test', source: 'Production' });
    expect(scope.get('version')).toMatchObject({ value: 'v1', source: 'Global' });
    expect(scope.get('token')?.isSecret).toBe(true);
  });
  it('ignores disabled and blank-named variables', () => {
    const scope = buildScope(envs, 'prod');
    expect(scope.has('off')).toBe(false);
    expect(scope.has('')).toBe(false);
  });
  it('uses only Global without an active environment', () => {
    expect(buildScope(envs, null).get('base_url')?.value).toBe('https://global.test');
    expect(buildScope(envs, 'missing').get('base_url')?.source).toBe('Global');
  });
});

describe('resolveVariables', () => {
  const scope = buildScope(envs, 'dev');
  it('replaces variables and tolerates inner whitespace', () => {
    expect(resolveVariables('{{base_url}}/{{ version }}/users', scope)).toEqual({
      value: 'http://localhost:3000/v1/users',
      unresolved: [],
    });
  });
  it('keeps unknown variables and reports them', () => {
    expect(resolveVariables('{{base_url}}/{{nope}}/{{nope}}', scope)).toEqual({
      value: 'http://localhost:3000/{{nope}}/{{nope}}',
      unresolved: ['nope'],
    });
  });
  it('expands nested references and stops on cycles', () => {
    const nested = buildScope([env(GLOBAL_ENV_ID, 'Global', [v('host', 'api.test'), v('url', 'https://{{host}}'), v('a', '{{b}}'), v('b', '{{a}}')])], null);
    expect(resolveVariables('{{url}}/x', nested).value).toBe('https://api.test/x');
    expect(() => resolveVariables('{{a}}', nested)).not.toThrow();
  });
  it('returns text without braces untouched', () => {
    expect(resolveVariables('plain', scope)).toEqual({ value: 'plain', unresolved: [] });
  });
});

describe('tokenizeVariables / variableAt', () => {
  it('splits text with offsets', () => {
    expect(tokenizeVariables('{{a}}/x?{{ b }}')).toEqual([
      { text: '{{a}}', variable: 'a', start: 0 },
      { text: '/x?', start: 5 },
      { text: '{{ b }}', variable: 'b', start: 8 },
    ]);
  });
  it('finds the token under an offset', () => {
    expect(variableAt('x {{token}} y', 4)?.variable).toBe('token');
    expect(variableAt('x {{token}} y', 0)).toBeUndefined();
    expect(variableAt('x {{token}} y', 11)).toBeUndefined();
  });
});

describe('maskSecret', () => {
  it('shows the first 8 characters', () => {
    expect(maskSecret('sk_live_abcdef')).toBe('sk_live_••••••••••••');
    expect(maskSecret('abc')).toBe('••••••••');
  });
});
