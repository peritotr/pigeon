/// <reference types="node" />
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { exportPostmanCollection, parsePostmanCollection } from './postmanCompat';
import { applyPreRequestScript } from './preRequest';
import { blankRequest, normalizeRequest, toEditableRequest } from './requestModel';
import { prepareRequest } from './requestBuilder';
import { DEFAULT_SETTINGS, type SavedRequest } from '../types/workspace';
import type { VariableScope } from './variableResolver';

const scope: VariableScope = new Map([
  ['base', { name: 'base', value: 'https://api.test', source: 'Dev', isSecret: false }],
  ['secret', { name: 'secret', value: 's3', source: 'Dev', isSecret: true }],
]);
const ctx = { scope, environment: { name: 'Dev', values: { base: 'https://api.test', secret: 's3' } }, globals: {}, info: { requestName: 'R', iteration: 0 } };

describe('applyPreRequestScript', () => {
  it('returns the request unchanged when there is no script', async () => {
    const r = blankRequest('{{base}}/x');
    const out = await applyPreRequestScript(r, ctx);
    expect(out).toEqual({ request: r, scope, output: null });
  });

  it('applies request changes and variables; the result prepares like any request', async () => {
    const r = {
      ...blankRequest('{{base}}/orders'),
      method: 'POST' as const,
      bodyMode: 'json' as const,
      body: '{"n":1}',
      headers: [
        { id: 'h1', key: 'Accept', value: 'json', enabled: true },
        { id: 'h2', key: 'X-Off', value: '1', enabled: false },
      ],
      preRequestScript: `
        pm.variables.set('sig', CryptoJS.HmacSHA256('x', pm.variables.get('secret')).toString());
        pm.request.headers.upsert({ key: 'X-Sig', value: '{{sig}}' });
        pm.request.url = pm.request.url + '?v=2';
        pm.environment.set('last', 'now');
      `,
    };
    const out = await applyPreRequestScript(r, ctx);
    expect(out.output?.error).toBeUndefined();
    expect(out.output?.environmentSet).toEqual({ last: 'now' });
    expect(out.request.url).toBe('{{base}}/orders?v=2');
    expect(out.request.headers.map((h) => [h.key, h.enabled])).toEqual([['X-Off', false], ['Accept', true], ['X-Sig', true]]);
    expect(out.scope.get('last')?.source).toBe('Dev');
    const prepared = prepareRequest(out.request, out.scope, DEFAULT_SETTINGS);
    expect(prepared.url).toBe('https://api.test/orders?v=2');
    expect(prepared.headers).toContainEqual(['X-Sig', createHmac('sha256', 's3').update('x').digest('hex')]);
  });

  it('reports a failing script without changing the request', async () => {
    const r = { ...blankRequest('{{base}}'), preRequestScript: 'throw new Error("nope")' };
    const out = await applyPreRequestScript(r, ctx);
    expect(out.output?.error).toMatch(/^Error: nope/);
    expect(out.request).toBe(r);
  });
});

describe('model and Postman round trip', () => {
  it('the script is part of the dirty check and survives sanitizing', () => {
    const a = blankRequest('x');
    expect(normalizeRequest({ ...a, preRequestScript: 'pm.x()' })).not.toBe(normalizeRequest(a));
    expect(normalizeRequest({ ...a, preRequestScript: '  ' })).toBe(normalizeRequest(a));
    expect(toEditableRequest({ ...a, preRequestScript: 'pm.x()' }).preRequestScript).toBe('pm.x()');
  });

  it('exports as a prerequest event and imports it back; other scripts produce warnings', () => {
    const saved: SavedRequest = { id: 'r1', collectionId: 'c', name: 'Signed', sortOrder: 0, createdAt: 0, updatedAt: 0, request: { ...blankRequest('https://x.test'), preRequestScript: "console.log('a');\nconsole.log('b');" } };
    const doc = exportPostmanCollection('c', [{ id: 'c', parentId: null, name: 'C', sortOrder: 0, createdAt: 0, updatedAt: 0 }], [saved], 'pm') as { item: Array<{ event?: unknown }> };
    expect(doc.item[0].event).toEqual([{ listen: 'prerequest', script: { type: 'text/javascript', exec: ["console.log('a');", "console.log('b');"] } }]);
    const back = parsePostmanCollection(
      JSON.stringify({
        ...doc,
        event: [{ listen: 'prerequest', script: { exec: ['x()'] } }],
        item: [{ ...doc.item[0], event: [...(doc.item[0].event as unknown[]), { listen: 'test', script: { exec: ['pm.test()'] } }] }],
      }),
    );
    expect(back.requests[0].request.preRequestScript).toBe("console.log('a');\nconsole.log('b');");
    expect(back.warnings).toEqual([
      'C: collection/folder pre-request scripts are not run; only request-level scripts are',
      'Signed: test scripts are not run; use the Tests tab (assertions) instead',
    ]);
  });
});
