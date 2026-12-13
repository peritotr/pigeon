import { describe, expect, it } from 'vitest';
import { escapeMarkup, reportFileName, toHtmlReport, toJUnitXml, type RunReport } from './runReport';
import type { RunStep } from './runner';

const step = (p: Partial<RunStep> & Pick<RunStep, 'name' | 'status'>): RunStep => ({
  requestId: p.name,
  folder: '',
  method: 'GET',
  assertions: [],
  captured: [],
  ...p,
});

const report: RunReport = {
  name: 'Shop <API> & "Co"',
  environment: 'Staging',
  startedAt: Date.UTC(2026, 11, 12, 9, 30, 0),
  durationMs: 2345,
  steps: [
    step({
      name: 'Login',
      status: 'passed',
      method: 'POST',
      url: 'https://api.test/login',
      httpStatus: 200,
      timeMs: 120,
      assertions: [{ id: 'a1', pass: true, label: 'Status equals 200', expectedText: '200', actualText: '200' }],
      captured: [{ id: 'c1', variable: 'token', ok: true, value: 'x', environment: 'Staging' }],
    }),
    step({
      name: 'List orders',
      folder: 'Orders',
      status: 'failed',
      url: 'https://api.test/orders?a=1&b=2',
      httpStatus: 200,
      timeMs: 1500,
      assertions: [
        { id: 'a2', pass: true, label: 'Status equals 200', expectedText: '200', actualText: '200' },
        { id: 'a3', pass: false, label: 'Response Time less than 1000 ms', expectedText: 'less than 1000 ms', actualText: '1500 ms' },
      ],
    }),
    step({ name: 'Refused', status: 'error', url: 'http://localhost:4999/x', error: 'ECONNREFUSED: connection refused' }),
    step({ name: 'Later', status: 'skipped' }),
  ],
};

/** Every opened element is closed in order (enough to catch broken markup in generated XML). */
function balanced(xml: string): boolean {
  const stack: string[] = [];
  for (const m of xml.matchAll(/<(\/?)([a-zA-Z-]+)[^>]*?(\/?)>/g)) {
    const [, closing, tag, selfClosing] = m;
    if (selfClosing) continue;
    if (closing) {
      if (stack.pop() !== tag) return false;
    } else stack.push(tag);
  }
  return stack.length === 0;
}

describe('escapeMarkup', () => {
  it('escapes markup characters and drops invalid control characters', () => {
    expect(escapeMarkup(`<a href="x">'&'</a>\u0001`)).toBe('&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;');
  });
});

describe('toJUnitXml', () => {
  const xml = toJUnitXml(report);

  it('writes suite totals CI systems read', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<testsuite name="Shop &lt;API&gt; &amp; &quot;Co&quot;" tests="4" failures="1" errors="1" skipped="1" time="2.345" timestamp="2026-12-12T09:30:00">');
    expect(xml).toContain('<property name="environment" value="Staging"/>');
    expect(balanced(xml.replace(/^<\?xml[^>]*>/, ''))).toBe(true);
  });

  it('maps step results to testcase children', () => {
    expect(xml).toContain('<testcase classname="Shop &lt;API&gt; &amp; &quot;Co&quot; / Orders" name="List orders" time="1.500">');
    expect(xml).toContain('<failure message="1 of 2 tests failed" type="AssertionFailure">✗ Response Time less than 1000 ms — expected less than 1000 ms, actual 1500 ms</failure>');
    expect(xml).toContain('<error message="ECONNREFUSED: connection refused" type="RequestError"/>');
    expect(xml).toContain('<testcase classname="Shop &lt;API&gt; &amp; &quot;Co&quot;" name="Later" time="0.000">\n      <skipped message="skipped"/>');
    expect(xml).toContain('GET https://api.test/orders?a=1&amp;b=2');
    expect(xml).toContain('{{token}} captured → Staging');
  });
});

describe('toHtmlReport', () => {
  const html = toHtmlReport(report);

  it('is a self-contained page without scripts', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).not.toMatch(/<script|<link|https?:\/\/(?!api\.test|localhost)/);
    expect(html).toContain('<title>Shop &lt;API&gt; &amp; &quot;Co&quot; — Run report</title>');
  });

  it('shows the verdict, totals and per-request details', () => {
    expect(html).toContain('<b class="verdict">Failed</b><span>1 passed · 1 failed · 1 errors · 1 skipped</span>');
    expect(html).toContain('<b>2/3</b><span>tests passed</span>');
    expect(html).toContain('<span class="badge failed">FAIL</span>');
    expect(html).toContain('✗ Response Time less than 1000 ms <span class="muted">— expected less than 1000 ms, actual</span> 1500 ms');
    expect(html).toContain('ECONNREFUSED: connection refused');
    expect(html).toContain('<td class="num">1.50 s</td>');
  });

  it('reports a clean run as passed', () => {
    const clean = toHtmlReport({ ...report, steps: [report.steps[0]] });
    expect(clean).toContain('<b class="verdict">Passed</b>');
  });
});

describe('reportFileName', () => {
  it('builds a safe name with the run date', () => {
    expect(reportFileName({ ...report, startedAt: new Date(2026, 11, 12, 10).getTime() })).toBe('Shop-API-Co-run-2026-12-12');
    expect(reportFileName({ ...report, name: '***' })).toMatch(/^collection-run-/);
  });
});
