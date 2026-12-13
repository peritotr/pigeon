/// <reference types="node" />
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runPreRequestScript, type ScriptInput } from './scriptSandbox';

const input = (script: string, patch: Partial<ScriptInput> = {}): ScriptInput => ({
  script,
  request: { method: 'POST', url: '{{base}}/orders', headers: [{ key: 'Accept', value: 'application/json' }], body: '{"a":1}' },
  variables: { base: 'https://api.test', user: 'ada', shared: 'from-env' },
  environment: { name: 'Dev', values: { base: 'https://api.test', shared: 'from-env' } },
  globals: { region: 'eu' },
  info: { requestName: 'Create order', iteration: 0 },
  ...patch,
});

describe('pre-request script sandbox', () => {
  it('reads variables, changes the request and sets variables', async () => {
    const out = await runPreRequestScript(
      input(`
        const ts = '1700000000';
        pm.request.headers.upsert({ key: 'X-Ts', value: ts });
        pm.request.headers.add({ key: 'X-User', value: pm.variables.get('user') });
        pm.request.headers.remove('accept');
        pm.request.url = pm.request.url + '?r=' + pm.globals.get('region');
        pm.request.method = 'put';
        const body = JSON.parse(pm.request.body.raw); body.b = 2; pm.request.body.raw = JSON.stringify(body);
        pm.variables.set('nonce', 42);
        pm.environment.set('lastRun', ts);
        pm.environment.unset('shared');
        pm.globals.set('g', 'x');
        console.log('hello', { n: 1 }, pm.info.requestName, pm.variables.replaceIn('{{user}}@{{nonce}}'));
      `),
    );
    expect(out.error).toBeUndefined();
    expect(out.request).toEqual({
      method: 'PUT',
      url: '{{base}}/orders?r=eu',
      headers: [{ key: 'X-Ts', value: '1700000000' }, { key: 'X-User', value: 'ada' }],
      body: '{"a":1,"b":2}',
    });
    expect(out.localVariables).toEqual({ nonce: '42' });
    expect(out.environmentSet).toEqual({ lastRun: '1700000000' });
    expect(out.environmentUnset).toEqual(['shared']);
    expect(out.globalsSet).toEqual({ g: 'x' });
    expect(out.logs).toEqual([{ level: 'log', text: 'hello {"n":1} Create order ada@42' }]);
  });

  it('CryptoJS subset matches node:crypto', async () => {
    const out = await runPreRequestScript(
      input(`
        const sig = CryptoJS.HmacSHA256('GET\\n/orders', 'secret').toString(CryptoJS.enc.Base64);
        const hex = CryptoJS.SHA256('abc').toString();
        const md5 = CryptoJS.MD5('').toString(CryptoJS.enc.Hex);
        const b64 = CryptoJS.enc.Base64.stringify(CryptoJS.enc.Utf8.parse('çay ☕'));
        const back = CryptoJS.enc.Utf8.stringify(CryptoJS.enc.Base64.parse(b64));
        console.log(sig, hex, md5, b64, back, btoa('user:pass'), atob('dXNlcjpwYXNz'));
      `),
    );
    expect(out.error).toBeUndefined();
    const expected = [
      createHmac('sha256', 'secret').update('GET\n/orders').digest('base64'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      'd41d8cd98f00b204e9800998ecf8427e',
      Buffer.from('çay ☕').toString('base64'),
      'çay ☕',
      'dXNlcjpwYXNz',
      'user:pass',
    ].join(' ');
    expect(out.logs[0].text).toBe(expected);
  });

  it('reports errors with the logs written before them', async () => {
    const out = await runPreRequestScript(input(`console.warn('before'); null.x;`));
    expect(out.error).toMatch(/^TypeError: /);
    expect(out.logs).toEqual([{ level: 'warn', text: 'before' }]);
    expect((await runPreRequestScript(input('this is not js'))).error).toMatch(/SyntaxError/);
    expect((await runPreRequestScript(input('throw "plain"'))).error).toBe('Uncaught plain');
  });

  it('has no network, host or module access', async () => {
    const out = await runPreRequestScript(
      input(`console.log(typeof fetch, typeof XMLHttpRequest, typeof window, typeof process, typeof require, typeof __TAURI_INTERNALS__, typeof setTimeout);
        pm.sendRequest('https://evil.test');`),
    );
    expect(out.logs[0].text).toBe('undefined undefined undefined undefined undefined undefined undefined');
    expect(out.error).toMatch(/not available: scripts run sandboxed/);
  });

  it('stops endless loops and runaway memory', { timeout: 30_000 }, async () => {
    const loop = await runPreRequestScript(input('while (true) {}'), { timeoutMs: 100, memoryBytes: 32 * 1024 * 1024 });
    expect(loop.error).toBe('Script stopped after 100 ms (time limit)');
    const catchLoop = await runPreRequestScript(input('for (;;) { try { while (true) {} } catch (e) {} }'), { timeoutMs: 100, memoryBytes: 32 * 1024 * 1024 });
    expect(catchLoop.error).toMatch(/time limit/);
    const mem = await runPreRequestScript(input('const a = []; for (;;) a.push("x".repeat(1e5));'), { timeoutMs: 10_000, memoryBytes: 8 * 1024 * 1024 });
    expect(mem.error).toMatch(/memory limit/);
    const deep = await runPreRequestScript(input('const f = () => f(); f();'));
    expect(deep.error).toMatch(/stack overflow|RangeError|InternalError/i);
    // The engine recovers for the next script.
    expect((await runPreRequestScript(input('console.log(1 + 1)'))).logs[0].text).toBe('2');
  });

  it('environment.set without an active environment is ignored with a warning', async () => {
    const out = await runPreRequestScript(input(`pm.environment.set('a', 1);`, { environment: { name: null, values: {} } }));
    expect(out.environmentSet).toEqual({});
    expect(out.logs[0]).toMatchObject({ level: 'warn' });
  });
});