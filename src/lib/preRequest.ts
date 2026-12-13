import type { HttpMethod } from '../types/http';
import type { RequestDefinition } from '../types/workspace';
import { newRowId } from './urlParams';
import { runPreRequestScript, type ScriptOutput } from './scriptSandbox';
import type { VariableScope } from './variableResolver';

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export interface PreRequestContext {
  scope: VariableScope;
  environment: { name: string | null; values: Record<string, string> };
  globals: Record<string, string>;
  info: { requestName: string; iteration: number };
}

export interface PreRequestResult {
  request: RequestDefinition;
  /** Scope for resolving this request: script variables laid over the input scope. */
  scope: VariableScope;
  /** Null when the request has no script. */
  output: ScriptOutput | null;
}

export const hasPreRequestScript = (r: RequestDefinition) => !!r.preRequestScript?.trim();

const rawBody = (r: RequestDefinition) => r.bodyMode === 'json' || r.bodyMode === 'text';

/**
 * Runs the request's pre-request script (if any) and returns the request and scope to send with.
 * Environment/global writes are only reported in `output`; the caller persists them.
 */
export async function applyPreRequestScript(request: RequestDefinition, ctx: PreRequestContext): Promise<PreRequestResult> {
  if (!hasPreRequestScript(request)) return { request, scope: ctx.scope, output: null };
  const enabled = request.headers.filter((h) => h.enabled && h.key.trim());
  const before = { method: request.method, url: request.url, headers: enabled.map(({ key, value }) => ({ key, value })), body: rawBody(request) ? request.body : '' };
  const output = await runPreRequestScript({
    script: request.preRequestScript ?? '',
    request: before,
    variables: Object.fromEntries([...ctx.scope.values()].map((v) => [v.name, v.value])),
    environment: ctx.environment,
    globals: ctx.globals,
    info: ctx.info,
  });
  if (output.error) return { request, scope: ctx.scope, output };

  const after = output.request;
  const method = METHODS.includes(after.method as HttpMethod) ? (after.method as HttpMethod) : request.method;
  const headersChanged = JSON.stringify(after.headers) !== JSON.stringify(before.headers);
  const next: RequestDefinition = {
    ...request,
    method,
    url: after.url,
    headers: headersChanged
      ? [...request.headers.filter((h) => !h.enabled || !h.key.trim()), ...after.headers.map((h) => ({ id: newRowId(), key: h.key, value: h.value, enabled: true }))]
      : request.headers,
    body: rawBody(request) && after.body !== before.body ? after.body : request.body,
  };

  const scope = new Map(ctx.scope);
  const envName = ctx.environment.name ?? 'Global';
  for (const name of output.environmentUnset) if (scope.get(name)?.source === envName) scope.delete(name);
  for (const [name, value] of Object.entries(output.globalsSet)) if (!scope.has(name) || scope.get(name)?.source === 'Global') scope.set(name, { name, value, source: 'Global', isSecret: false });
  for (const [name, value] of Object.entries(output.environmentSet)) scope.set(name, { name, value, source: envName, isSecret: false });
  for (const [name, value] of Object.entries(output.localVariables)) scope.set(name, { name, value, source: 'Script', isSecret: false });
  return { request: next, scope, output };
}
