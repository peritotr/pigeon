import { summarize, type RunStatus, type RunStep, type RunSummary } from './runner';

/** A finished Collection Runner run, as exported to JUnit XML or HTML. */
export interface RunReport {
  /** Collection or folder that was run. */
  name: string;
  environment: string;
  startedAt: number;
  durationMs: number;
  steps: RunStep[];
}

const XML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

/** Escapes text for XML/HTML and drops characters XML 1.0 does not allow. */
export function escapeMarkup(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
}

/** "Login" or "Login [iteration 2]" for multi-iteration runs. */
export const stepTitle = (step: RunStep) => (step.iteration ? `${step.name} [iteration ${step.iteration}]` : step.name);

const seconds = (ms: number | undefined) => ((ms ?? 0) / 1000).toFixed(3);

function failureText(step: RunStep): string {
  const lines = step.assertions.filter((a) => !a.pass).map((a) => `✗ ${a.label} — expected ${a.expectedText}, actual ${a.actualText}`);
  return lines.join('\n');
}

function stepOutput(step: RunStep): string {
  const lines: string[] = [];
  for (const l of step.logs ?? []) lines.push(`console: ${l}`);
  if (step.url) lines.push(`${step.method} ${step.url}`);
  if (step.httpStatus !== undefined) lines.push(`HTTP ${step.httpStatus} in ${step.timeMs ?? 0} ms`);
  for (const a of step.assertions) lines.push(`${a.pass ? '✓' : '✗'} ${a.label}${a.pass ? '' : ` — actual ${a.actualText}`}`);
  for (const c of step.captured) lines.push(c.ok ? `{{${c.variable}}} captured${c.environment ? ` → ${c.environment}` : ''}` : `{{${c.variable}}} not captured: ${c.error ?? ''}`);
  return lines.join('\n');
}

/**
 * JUnit XML (the format CI systems read): one <testsuite> for the run, one <testcase> per request.
 * Failed tests → <failure>, transport errors → <error>, skipped/cancelled → <skipped/>.
 */
export function toJUnitXml(report: RunReport): string {
  const s = summarize(report.steps, report.durationMs);
  const attrs = (o: Record<string, string | number>) =>
    Object.entries(o)
      .map(([k, v]) => `${k}="${escapeMarkup(String(v))}"`)
      .join(' ');
  const suite = attrs({
    name: report.name,
    tests: s.total,
    failures: s.failed,
    errors: s.errors,
    skipped: s.skipped,
    time: seconds(report.durationMs),
    timestamp: new Date(report.startedAt).toISOString().replace(/\.\d{3}Z$/, ''),
  });
  const cases = report.steps.map((step) => {
    const head = `    <testcase ${attrs({ classname: step.folder ? `${report.name} / ${step.folder}` : report.name, name: stepTitle(step), time: seconds(step.timeMs) })}`;
    const body: string[] = [];
    if (step.status === 'failed') {
      const n = step.assertions.filter((a) => !a.pass).length;
      body.push(`      <failure ${attrs({ message: `${n} of ${step.assertions.length} tests failed`, type: 'AssertionFailure' })}>${escapeMarkup(failureText(step))}</failure>`);
    } else if (step.status === 'error') {
      body.push(`      <error ${attrs({ message: step.error ?? 'Request failed', type: 'RequestError' })}/>`);
    } else if (step.status === 'skipped' || step.status === 'cancelled' || step.status === 'pending') {
      body.push(`      <skipped ${attrs({ message: step.status })}/>`);
    }
    const out = stepOutput(step);
    if (out) body.push(`      <system-out>${escapeMarkup(out)}</system-out>`);
    return body.length ? `${head}>\n${body.join('\n')}\n    </testcase>` : `${head}/>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites ${attrs({ name: report.name, tests: s.total, failures: s.failed, errors: s.errors, skipped: s.skipped, time: seconds(report.durationMs) })}>`,
    `  <testsuite ${suite}>`,
    `    <properties><property ${attrs({ name: 'environment', value: report.environment })}/></properties>`,
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
}

const STATUS_LABEL: Record<RunStatus, string> = {
  pending: 'WAIT',
  running: 'RUN',
  passed: 'PASS',
  failed: 'FAIL',
  error: 'ERROR',
  skipped: 'SKIP',
  cancelled: 'STOPPED',
};

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

function summaryLine(s: RunSummary): string {
  const parts = [`${s.passed} passed`, `${s.failed} failed`, `${s.errors} errors`];
  if (s.skipped) parts.push(`${s.skipped} skipped`);
  return parts.join(' · ');
}

/** A single self-contained HTML page (inline CSS, no scripts) that follows the system light/dark setting. */
export function toHtmlReport(report: RunReport): string {
  const s = summarize(report.steps, report.durationMs);
  const e = escapeMarkup;
  const ok = s.failed === 0 && s.errors === 0;
  const rows = report.steps
    .map((step) => {
      const details: string[] = [];
      for (const l of step.logs ?? []) details.push(`<div class="muted">› ${e(l)}</div>`);
      if (step.url) details.push(`<div class="url">${e(step.method)} ${e(step.url)}</div>`);
      if (step.error) details.push(`<div class="bad">${e(step.error)}</div>`);
      for (const a of step.assertions) {
        details.push(
          `<div class="${a.pass ? 'good' : 'bad'}">${a.pass ? '✓' : '✗'} ${e(a.label)}${a.pass ? '' : ` <span class="muted">— expected ${e(a.expectedText)}, actual</span> ${e(a.actualText)}`}</div>`,
        );
      }
      for (const c of step.captured) {
        details.push(`<div class="${c.ok ? 'muted' : 'bad'}">{{${e(c.variable)}}} ${c.ok ? `captured${c.environment ? ` → ${e(c.environment)}` : ''}` : `not captured: ${e(c.error ?? '')}`}</div>`);
      }
      const passed = step.assertions.filter((a) => a.pass).length;
      return `<tr class="${step.status}">
  <td><span class="badge ${step.status}">${STATUS_LABEL[step.status]}</span></td>
  <td class="method">${e(step.method)}</td>
  <td><div class="name">${e(step.name)}${step.iteration ? ` <span class="muted">#${step.iteration}</span>` : ''}</div>${step.folder ? `<div class="muted">${e(step.folder)}</div>` : ''}${details.length ? `<div class="details">${details.join('')}</div>` : ''}</td>
  <td class="num">${step.assertions.length ? `${passed}/${step.assertions.length}` : ''}</td>
  <td class="num">${step.httpStatus ?? ''}</td>
  <td class="num">${step.timeMs !== undefined ? formatDuration(step.timeMs) : ''}</td>
</tr>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(report.name)} — Run report</title>
<style>
  :root { color-scheme: light dark; --bg:#ffffff; --fg:#1f2328; --muted:#656d76; --border:#d0d7de; --surface:#f6f8fa; --good:#1a7f37; --bad:#cf222e; --warn:#9a6700; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0d1117; --fg:#e6edf3; --muted:#8b949e; --border:#30363d; --surface:#161b22; --good:#3fb950; --bad:#f85149; --warn:#d29922; } }
  body { margin:0; padding:32px; background:var(--bg); color:var(--fg); font:14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; }
  h1 { margin:0 0 4px; font-size:20px; }
  .meta { color:var(--muted); margin-bottom:20px; }
  .summary { display:flex; gap:12px; flex-wrap:wrap; margin-bottom:24px; }
  .card { border:1px solid var(--border); background:var(--surface); border-radius:8px; padding:10px 14px; min-width:96px; }
  .card b { display:block; font-size:20px; }
  .card span { color:var(--muted); font-size:12px; }
  .verdict { font-weight:600; color:${ok ? 'var(--good)' : 'var(--bad)'}; }
  table { width:100%; border-collapse:collapse; }
  th { text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); border-bottom:1px solid var(--border); padding:6px 8px; }
  td { border-bottom:1px solid var(--border); padding:8px; vertical-align:top; }
  .num { text-align:right; white-space:nowrap; font-family:ui-monospace, "JetBrains Mono", monospace; font-size:12px; }
  .method { font-family:ui-monospace, "JetBrains Mono", monospace; font-size:12px; font-weight:600; }
  .name { font-weight:500; }
  .details { margin-top:6px; font-family:ui-monospace, "JetBrains Mono", monospace; font-size:12px; display:grid; gap:2px; }
  .url, .muted { color:var(--muted); word-break:break-all; }
  .good { color:var(--good); } .bad { color:var(--bad); }
  .badge { display:inline-block; min-width:52px; text-align:center; border-radius:4px; padding:1px 6px; font:600 11px ui-monospace, monospace; border:1px solid currentColor; }
  .badge.passed { color:var(--good); } .badge.failed, .badge.error { color:var(--bad); }
  .badge.skipped, .badge.pending, .badge.running { color:var(--muted); } .badge.cancelled { color:var(--warn); }
</style>
</head>
<body>
<h1>${e(report.name)}</h1>
<div class="meta">Environment: ${e(report.environment)} · Started ${e(new Date(report.startedAt).toLocaleString('en-GB'))} · Duration ${formatDuration(report.durationMs)}</div>
<div class="summary">
  <div class="card"><b class="verdict">${ok ? 'Passed' : 'Failed'}</b><span>${e(summaryLine(s))}</span></div>
  <div class="card"><b>${s.total}</b><span>requests</span></div>
  <div class="card"><b class="good">${s.passed}</b><span>passed</span></div>
  <div class="card"><b class="${s.failed ? 'bad' : ''}">${s.failed}</b><span>failed</span></div>
  <div class="card"><b class="${s.errors ? 'bad' : ''}">${s.errors}</b><span>errors</span></div>
  <div class="card"><b>${s.assertionsPassed}/${s.assertionsPassed + s.assertionsFailed}</b><span>tests passed</span></div>
</div>
<table>
<thead><tr><th>Result</th><th>Method</th><th>Request</th><th class="num">Tests</th><th class="num">Status</th><th class="num">Time</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</body>
</html>
`;
}

/** "My API / Users" + date → "My-API-Users-run-2026-12-12" (safe as a file name). */
export function reportFileName(report: RunReport): string {
  const d = new Date(report.startedAt);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const base = report.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'collection';
  return `${base}-run-${date}`;
}
