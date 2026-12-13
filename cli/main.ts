import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fromFolderFiles, isManagedPath, type FolderFile } from '../src/lib/workspaceFolder';
import { parseEnvironmentFile } from '../src/lib/environmentFile';
import { iterationCount, parseRunData, type RunData } from '../src/lib/runData';
import { summarize, type RunStep } from '../src/lib/runner';
import { toHtmlReport, toJUnitXml, type RunReport } from '../src/lib/runReport';
import { parseCommand, USAGE, UsageError, varsFromEnv, type CliOptions, type MockOptions } from './args';
import { buildMockRoutes } from '../src/lib/mock';
import { startMockServer, type MockServer } from './mock';
import { sendNode } from './nodeHttp';
import { invokeGrpc } from '../server/src/grpcClient';
import { buildCliScope, findFolder, findRequest, loadCollection, loadTestCli, runCollectionCli, type LoadedCollection, type VariableSource } from './run';

const paint = (on: boolean) => (code: string, s: string) => (on ? `\u001b[${code}m${s}\u001b[0m` : s);

const BADGE: Record<RunStep['status'], [string, string]> = {
  pending: ['WAIT', '2'],
  running: ['RUN', '36'],
  passed: ['PASS', '32'],
  failed: ['FAIL', '31'],
  error: ['ERR ', '31'],
  skipped: ['SKIP', '2'],
  cancelled: ['STOP', '33'],
};

function formatMs(ms: number | undefined): string {
  if (ms === undefined) return '';
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** A workspace folder (collection.json + *.request.json, as written by "Save to Folder"). */
async function loadFolder(dir: string): Promise<LoadedCollection> {
  const files: FolderFile[] = [];
  const walk = async (rel: string, depth: number) => {
    if (depth > 12) return;
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') await walk(path, depth + 1);
      else if (entry.isFile() && isManagedPath(path)) files.push({ path, content: await readFile(join(dir, path), 'utf8') });
    }
  };
  await walk('', 0);
  let n = 0;
  const { workspace, problems } = fromFolderFiles(files, () => `cli-${++n}`);
  if (!workspace) throw new UsageError(`${dir}: ${problems.map((p) => `${p.path}: ${p.message}`).join('; ')}`);
  return {
    name: workspace.root.name,
    rootId: workspace.root.id,
    collections: workspace.collections,
    requests: workspace.requests,
    variables: [],
    warnings: problems.map((p) => `${p.path}: ${p.message}`),
  };
}

async function readText(path: string, what: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    throw new UsageError(`Cannot read ${what} ${path}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
  }
}

export async function main(argv: string[], out: NodeJS.WritableStream = process.stdout, err: NodeJS.WritableStream = process.stderr): Promise<number> {
  let cmd;
  try {
    cmd = parseCommand(argv, Boolean((out as NodeJS.WriteStream).isTTY));
  } catch (e) {
    err.write(`${(e as Error).message}\n\n${USAGE}\n`);
    return 2;
  }
  if (cmd === 'help') {
    out.write(`${USAGE}\n`);
    return 0;
  }
  if (cmd.command === 'mock') {
    try {
      const server = await mock(cmd.options, out);
      // Runs until Ctrl+C.
      await new Promise<void>((resolve) => {
        const stop = () => void server.close().then(resolve);
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      return 0;
    } catch (e) {
      err.write(`${e instanceof UsageError ? e.message : `Cannot start the mock server: ${(e as Error).message}`}\n`);
      return 2;
    }
  }
  if (cmd.command === 'load') return load(cmd.options, out, err);
  return run(cmd.options, out, err);
}

/** Starts the mock server for `opts`; resolves once it listens. */
export async function mock(opts: MockOptions, out: NodeJS.WritableStream): Promise<MockServer> {
  const c = paint(opts.color);
  const print = (s = '') => out.write(`${s}\n`);
  let collection;
  try {
    collection = (await isDirectory(opts.collection)) ? await loadFolder(opts.collection) : loadCollection(await readText(opts.collection, 'collection'));
  } catch (e) {
    throw e instanceof UsageError ? e : new UsageError(`${opts.collection}: ${(e as Error).message}`);
  }
  let rootId = collection.rootId;
  if (opts.folder) {
    const id = findFolder(collection, opts.folder);
    if (!id) throw new UsageError(`Folder "${opts.folder}" not found in ${collection.name}`);
    rootId = id;
  }
  const routes = buildMockRoutes(collection.collections, collection.requests, rootId);
  const server = await startMockServer(() => routes, opts.port, opts.host, (line, status) => {
    if (!opts.quiet) print(c(status >= 500 ? '31' : status >= 400 ? '33' : '32', line));
  });
  print(`${c('1', `Mock server for ${collection.name}`)} ${c('2', 'listening on')} ${server.url}`);
  if (!opts.quiet) {
    for (const r of routes) {
      const n = r.examples.length;
      print(`  ${r.method.padEnd(7)}${r.path}  ${c(n ? '2' : '33', n ? `${n} example${n === 1 ? '' : 's'}` : 'no examples')}`);
    }
    print(c('2', 'Press Ctrl+C to stop.'));
  }
  return server;
}

/** Collection + variables (collection < environment file < PIGEON_VAR_* < --var). */
async function loadContext(opts: CliOptions) {
  let collection;
  try {
    collection = (await isDirectory(opts.collection)) ? await loadFolder(opts.collection) : loadCollection(await readText(opts.collection, 'collection'));
  } catch (e) {
    throw e instanceof UsageError ? e : new UsageError(`${opts.collection}: ${(e as Error).message}`);
  }
  const sources: VariableSource[] = [{ label: 'collection', values: collection.variables }];
  let envName = 'No Environment';
  if (opts.environment) {
    try {
      const env = parseEnvironmentFile(await readText(opts.environment, 'environment'));
      envName = env.name;
      sources.push({ label: env.name, values: env.variables });
    } catch (e) {
      throw e instanceof UsageError ? e : new UsageError(`${opts.environment}: ${(e as Error).message}`);
    }
  }
  sources.push({ label: 'process environment', values: varsFromEnv(process.env).map(([key, value]) => ({ key, value, isSecret: true })) });
  sources.push({ label: '--var', values: opts.vars.map(([key, value]) => ({ key, value })) });
  return { collection, envName, scope: buildCliScope(sources) };
}

async function load(opts: CliOptions, out: NodeJS.WritableStream, err: NodeJS.WritableStream): Promise<number> {
  const c = paint(opts.color);
  const print = (s = '') => out.write(`${s}\n`);
  try {
    if (!opts.request) throw new UsageError('load needs --request "<name>" (or "Folder/Name")');
    const { collection, envName, scope } = await loadContext(opts);
    const target = findRequest(collection, opts.request);
    if (!target) throw new UsageError(`Request "${opts.request}" not found in ${collection.name}`);
    const options = { vus: opts.vus ?? 10, durationMs: (opts.durationS ?? 30) * 1000, rampUpMs: (opts.rampUpS ?? 0) * 1000, thinkMs: opts.thinkMs ?? 0 };
    const thresholds = { ...(opts.p95 !== undefined ? { p95Ms: opts.p95 } : {}), ...(opts.maxErrorPct !== undefined ? { errorRatePct: opts.maxErrorPct } : {}) };
    if (!opts.quiet) {
      print(c('1', `Load test: ${target.request.protocol === 'grpc' ? 'gRPC' : target.request.method} ${target.name}`));
      print(c('2', `Environment: ${envName} · ${options.vus} virtual users · ${options.durationMs / 1000} s`));
      print();
    }
    let lastSecond = -1;
    const result = await loadTestCli(
      collection,
      target,
      scope,
      options,
      thresholds,
      { timeoutMs: opts.timeoutMs, insecure: opts.insecure, caFiles: opts.caFiles, cert: opts.cert, key: opts.key },
      sendNode,
      (snap) => {
        const sec = Math.floor(snap.elapsedMs / 1000);
        if (opts.quiet || sec === lastSecond) return;
        lastSecond = sec;
        print(c('2', `${String(sec).padStart(4)} s  ${String(snap.total).padStart(7)} req  ${snap.rps.toFixed(1).padStart(8)}/s  p95 ${formatMs(snap.latency.p95).padStart(8)}  ${snap.failed} failed`));
      },
      (p) => invokeGrpc(p),
    );
    const failPct = result.total ? (result.failed / result.total) * 100 : 0;
    const l = result.latency;
    if (!opts.quiet) print();
    print(`${c(result.passed ? '32' : '31', result.passed ? '✓' : '✗')} ${result.total} requests in ${formatMs(result.elapsedMs)} · ${result.rps.toFixed(1)}/s · ${failPct.toFixed(2)}% failed`);
    print(`  latency  min ${formatMs(l.min)} · avg ${formatMs(Math.round(l.avg))} · p50 ${formatMs(l.p50)} · p90 ${formatMs(l.p90)} · p95 ${formatMs(l.p95)} · p99 ${formatMs(l.p99)} · max ${formatMs(l.max)}`);
    print(`  status   ${result.statuses.map((st) => `${st.status}: ${st.count}`).join(' · ')}`);
    for (const e of result.errors) print(c('31', `  ${e.count}× ${e.message}`));
    for (const t of result.thresholds) print(`  ${c(t.pass ? '32' : '31', t.pass ? '✓' : '✗')} ${t.label} (${t.actual})`);
    if (opts.json) {
      await writeFile(opts.json, `${JSON.stringify({ request: target.name, environment: envName, options, limits: thresholds, ...result }, null, 2)}\n`, 'utf8');
      if (!opts.quiet) print(c('2', `JSON results → ${opts.json}`));
    }
    return result.passed ? 0 : 1;
  } catch (e) {
    if (e instanceof UsageError) {
      err.write(`${e.message}\n`);
      return 2;
    }
    err.write(`Unexpected error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return 1;
  }
}

async function run(opts: CliOptions, out: NodeJS.WritableStream, err: NodeJS.WritableStream): Promise<number> {
  const c = paint(opts.color);
  const print = (s = '') => out.write(`${s}\n`);

  try {
    const { collection, envName, scope } = await loadContext(opts);

    let rootId = collection.rootId;
    let runName = collection.name;
    if (opts.folder) {
      const id = findFolder(collection, opts.folder);
      if (!id) throw new UsageError(`Folder "${opts.folder}" not found in ${collection.name}`);
      rootId = id;
      runName = `${collection.name} / ${opts.folder}`;
    }

    if (!opts.quiet) {
      print(c('1', runName));
      print(c('2', `Environment: ${envName}`));
      for (const w of collection.warnings) print(c('33', `warning: ${w}`));
      print();
    }
    let data: RunData | null = null;
    if (opts.data) {
      try {
        data = parseRunData(await readText(opts.data, 'data'));
      } catch (e) {
        throw e instanceof UsageError ? e : new UsageError(`${opts.data}: ${(e as Error).message}`);
      }
    }
    const iterations = iterationCount(opts.iterations, data);
    if (!opts.quiet && (data || iterations > 1)) {
      print(c('2', `${iterations} iteration${iterations === 1 ? '' : 's'}${data ? ` · data: ${data.rows.length} row${data.rows.length === 1 ? '' : 's'} (${data.columns.join(', ')})` : ''}`));
      print();
    }
    const startedAt = Date.now();
    const { steps, durationMs } = await runCollectionCli(
      collection,
      rootId,
      scope,
      { delayMs: opts.delayMs, bail: opts.bail, timeoutMs: opts.timeoutMs, insecure: opts.insecure, caFiles: opts.caFiles, cert: opts.cert, key: opts.key, iterations, data, cookies: opts.cookies },
      { send: sendNode, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), grpc: (p) => invokeGrpc(p), readFile: (p) => readFile(p, 'utf8') },
      (step) => {
        if (opts.quiet) return;
        const [label, color] = BADGE[step.status];
        const where = step.folder ? c('2', ` ${step.folder}`) : '';
        const meta = [step.httpStatus, formatMs(step.timeMs)].filter((x) => x !== undefined && x !== '').join(' · ');
        print(`${c(color, label)} ${step.method.padEnd(6)} ${step.name}${step.iteration ? c('2', ` #${step.iteration}`) : ''}${where}${meta ? c('2', `  ${meta}`) : ''}`);
        for (const l of step.logs ?? []) print(`       ${c('2', `› ${l}`)}`);
        if (step.error) print(`       ${c('31', step.error)}`);
        for (const a of step.assertions.filter((x) => !x.pass)) print(`       ${c('31', '✗')} ${a.label} ${c('2', `— actual ${a.actualText}`)}`);
        for (const cap of step.captured.filter((x) => !x.ok)) print(`       ${c('33', `{{${cap.variable}}} not captured: ${cap.error ?? ''}`)}`);
      },
    );

    const s = summarize(steps, durationMs);
    if (!opts.quiet) print();
    const ok = s.failed === 0 && s.errors === 0 && s.total > 0;
    const parts = [c('32', `${s.passed} passed`), c(s.failed ? '31' : '2', `${s.failed} failed`), c(s.errors ? '31' : '2', `${s.errors} errors`)];
    if (s.skipped) parts.push(c('2', `${s.skipped} skipped`));
    print(`${c(ok ? '32' : '31', ok ? '✓' : '✗')} ${s.total} requests: ${parts.join(', ')} · tests ${s.assertionsPassed}/${s.assertionsPassed + s.assertionsFailed} · ${formatMs(durationMs)}`);
    if (s.total === 0) print(c('33', 'No requests to run.'));

    const report: RunReport = { name: runName, environment: envName, startedAt, durationMs, steps };
    const writes: Array<[string | undefined, () => string, string]> = [
      [opts.junit, () => toJUnitXml(report), 'JUnit XML'],
      [opts.html, () => toHtmlReport(report), 'HTML report'],
      [opts.json, () => `${JSON.stringify({ ...report, summary: s }, null, 2)}\n`, 'JSON results'],
    ];
    for (const [path, render, label] of writes) {
      if (!path) continue;
      await writeFile(path, render(), 'utf8');
      if (!opts.quiet) print(c('2', `${label} → ${path}`));
    }
    return ok ? 0 : 1;
  } catch (e) {
    if (e instanceof UsageError) {
      err.write(`${e.message}\n`);
      return 2;
    }
    err.write(`Unexpected error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return 1;
  }
}
