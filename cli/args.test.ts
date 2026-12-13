import { describe, expect, it } from 'vitest';
import { parseArgs, parseCommand, UsageError, varsFromEnv } from './args';

describe('parseArgs', () => {
  it('returns help for no arguments or -h', () => {
    expect(parseArgs([])).toBe('help');
    expect(parseArgs(['run', 'x.json', '--help'])).toBe('help');
  });

  it('parses every option, including --flag=value', () => {
    const o = parseArgs(
      ['run', 'c.json', '-e', 'env.json', '--var', 'a=1', '--var=b=x=y', '--folder', 'Orders/Admin', '--delay', '50', '--bail', '--no-cookies', '--timeout=900', '-k', '--junit', 'r.xml', '--html', 'r.html', '--json', 'r.json', '-q', '--no-color'],
      true,
    );
    expect(o).toEqual({
      collection: 'c.json',
      environment: 'env.json',
      vars: [
        ['a', '1'],
        ['b', 'x=y'],
      ],
      folder: 'Orders/Admin',
      delayMs: 50,
      cookies: false,
      bail: true,
      timeoutMs: 900,
      insecure: true,
      caFiles: [],
      junit: 'r.xml',
      html: 'r.html',
      json: 'r.json',
      quiet: true,
      color: false,
    });
  });

  it('rejects bad usage', () => {
    expect(() => parseArgs(['test', 'c.json'])).toThrow(/Unknown command "test". Use "run", "load" or "mock"/);
    expect(() => parseArgs(['run'])).toThrow(/Missing the collection/);
    expect(() => parseArgs(['run', 'a.json', 'b.json'])).toThrow(/one collection/);
    expect(() => parseArgs(['run', 'c.json', '--var', 'novalue'])).toThrow(/name=value/);
    expect(() => parseArgs(['run', 'c.json', '--delay', 'soon'])).toThrow(/whole number/);
    expect(() => parseArgs(['run', 'c.json', '--timeout', '0'])).toThrow(/greater than 0/);
    expect(() => parseArgs(['run', 'c.json', '-e'])).toThrow(/needs a value/);
    expect(() => parseArgs(['run', 'c.json', '--junit', '--bail'])).toThrow(UsageError);
    expect(() => parseArgs(['run', 'c.json', '--wat'])).toThrow(/Unknown option/);
    expect(() => parseArgs(['run', 'c.json', '--key', 'k.pem'])).toThrow(/--key needs --cert/);
    expect(() => parseArgs(['run', 'c.json', '-n', '0'])).toThrow(/between 1 and/);
    expect(() => parseArgs(['run', 'c.json', '--iterations', 'many'])).toThrow(/whole number/);
  });

  it('reads the data file and iteration count', () => {
    expect(parseArgs(['run', 'c.json', '-d', 'rows.csv', '-n', '3'])).toMatchObject({ data: 'rows.csv', iterations: 3 });
    expect(parseArgs(['run', 'c.json', '--data=rows.json', '--iterations=2'])).toMatchObject({ data: 'rows.json', iterations: 2 });
  });
});

describe('certificate options', () => {
  it('collects CA files and the client certificate', () => {
    expect(parseArgs(['run', 'c.json', '--ca', 'a.pem', '--ca=b.pem', '--cert', 'c.pem', '--key', 'c.key'])).toMatchObject({ caFiles: ['a.pem', 'b.pem'], cert: 'c.pem', key: 'c.key' });
  });
});

describe('varsFromEnv', () => {
  it('reads PIGEON_VAR_* only', () => {
    expect(varsFromEnv({ PIGEON_VAR_token: 't', PIGEON_VAR_: 'x', PATH: '/bin' })).toEqual([['token', 't']]);
  });
});

describe('parseCommand mock', () => {
  it('parses mock options with defaults', () => {
    expect(parseCommand(['mock', 'c.json'])).toEqual({ command: 'mock', options: { collection: 'c.json', port: 4000, host: '127.0.0.1', quiet: false, color: false } });
    expect(parseCommand(['mock', 'c.json', '-p', '0', '--host=0.0.0.0', '--folder', 'Pets', '-q'])).toMatchObject({ options: { port: 0, host: '0.0.0.0', folder: 'Pets', quiet: true } });
  });
  it('rejects bad mock usage', () => {
    expect(() => parseCommand(['mock'])).toThrow(/Missing the collection/);
    expect(() => parseCommand(['mock', 'c.json', '--port', '99999'])).toThrow(/between 0 and 65535/);
    expect(() => parseCommand(['mock', 'c.json', '--bail'])).toThrow(/Unknown option/);
  });
});

