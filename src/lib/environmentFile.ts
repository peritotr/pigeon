import type { Environment } from '../types/workspace';

/** Postman environment export (also what the CLI reads with `-e`). */
export interface PostmanEnvironment {
  id?: string;
  name: string;
  values: Array<{ key: string; value: string; type: 'default' | 'secret'; enabled: boolean }>;
  _postman_variable_scope: 'environment';
}

export interface EnvironmentFileVariable {
  key: string;
  value: string;
  enabled: boolean;
  isSecret: boolean;
}

export class EnvironmentFileError extends Error {}

/**
 * Secret values are left empty unless `includeSecrets` is set, so an exported file can be committed;
 * CI supplies them with `--var name=value` or `PIGEON_VAR_name`.
 */
export function toPostmanEnvironment(env: Environment, includeSecrets = false): PostmanEnvironment {
  return {
    id: env.id,
    name: env.name,
    values: env.variables
      .filter((v) => v.key.trim())
      .map((v) => ({ key: v.key.trim(), value: v.isSecret && !includeSecrets ? '' : v.value, type: v.isSecret ? 'secret' : 'default', enabled: v.enabled })),
    _postman_variable_scope: 'environment',
  };
}

/** Reads a Postman environment (`{ name, values: [...] }`) or a plain `{ "key": "value" }` object. */
export function parseEnvironmentFile(text: string): { name: string; variables: EnvironmentFileVariable[] } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new EnvironmentFileError('Environment file is not valid JSON');
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new EnvironmentFileError('Environment file must be a JSON object');
  const o = doc as Record<string, unknown>;
  if (Array.isArray(o.values)) {
    const variables = o.values
      .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object' && typeof (v as Record<string, unknown>).key === 'string')
      .map((v) => ({
        key: String(v.key).trim(),
        value: v.value === undefined || v.value === null ? '' : String(v.value),
        enabled: v.enabled !== false && v.disabled !== true,
        isSecret: v.type === 'secret',
      }))
      .filter((v) => v.key);
    return { name: typeof o.name === 'string' ? o.name : 'Environment', variables };
  }
  const variables = Object.entries(o)
    .filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v))
    .map(([key, v]) => ({ key: key.trim(), value: v === null ? '' : String(v), enabled: true, isSecret: false }))
    .filter((v) => v.key);
  return { name: 'Environment', variables };
}
