import { describe, expect, it } from 'vitest';
import { EnvironmentFileError, parseEnvironmentFile, toPostmanEnvironment } from './environmentFile';
import type { Environment } from '../types/workspace';

const env: Environment = {
  id: 'e1',
  name: 'Staging',
  color: '#000',
  sortOrder: 0,
  createdAt: 0,
  updatedAt: 0,
  variables: [
    { id: 'v1', key: 'baseUrl', value: 'https://staging.test', enabled: true, isSecret: false },
    { id: 'v2', key: 'token', value: 's3cr3t', enabled: true, isSecret: true },
    { id: 'v3', key: 'old', value: 'x', enabled: false, isSecret: false },
    { id: 'v4', key: '  ', value: 'ignored', enabled: true, isSecret: false },
  ],
};

describe('toPostmanEnvironment', () => {
  it('blanks secrets by default', () => {
    expect(toPostmanEnvironment(env)).toEqual({
      id: 'e1',
      name: 'Staging',
      values: [
        { key: 'baseUrl', value: 'https://staging.test', type: 'default', enabled: true },
        { key: 'token', value: '', type: 'secret', enabled: true },
        { key: 'old', value: 'x', type: 'default', enabled: false },
      ],
      _postman_variable_scope: 'environment',
    });
  });
  it('can include secret values', () => {
    expect(toPostmanEnvironment(env, true).values[1].value).toBe('s3cr3t');
  });
});

describe('parseEnvironmentFile', () => {
  it('round-trips a Postman environment', () => {
    const parsed = parseEnvironmentFile(JSON.stringify(toPostmanEnvironment(env, true)));
    expect(parsed).toEqual({
      name: 'Staging',
      variables: [
        { key: 'baseUrl', value: 'https://staging.test', enabled: true, isSecret: false },
        { key: 'token', value: 's3cr3t', enabled: true, isSecret: true },
        { key: 'old', value: 'x', enabled: false, isSecret: false },
      ],
    });
  });
  it('accepts a flat object of values', () => {
    expect(parseEnvironmentFile('{"baseUrl":"http://x","retries":3,"debug":true,"nested":{"a":1}}').variables).toEqual([
      { key: 'baseUrl', value: 'http://x', enabled: true, isSecret: false },
      { key: 'retries', value: '3', enabled: true, isSecret: false },
      { key: 'debug', value: 'true', enabled: true, isSecret: false },
    ]);
  });
  it('rejects invalid files', () => {
    expect(() => parseEnvironmentFile('nope')).toThrow(EnvironmentFileError);
    expect(() => parseEnvironmentFile('[1,2]')).toThrow(/JSON object/);
  });
});
