/**
 * Small load-test engine: N virtual users send the same request in a loop for a fixed time and the
 * results are summarised (throughput, latency percentiles, status codes, errors, a per-second
 * timeline) and checked against optional thresholds. Platform independent: the caller sends.
 */

export const MAX_VUS = 100;
export const MAX_DURATION_MS = 10 * 60_000;
/** Latencies kept for percentiles; beyond this a uniform reservoir sample is kept. */
const MAX_SAMPLES = 200_000;

export interface LoadOptions {
  /** Virtual users: requests in flight at the same time. */
  vus: number;
  durationMs: number;
  /** Stop after this many requests (optional). */
  maxRequests?: number;
  /** Pause of each virtual user between its requests. */
  thinkMs?: number;
  /** Users start spread over this time instead of all at once. */
  rampUpMs?: number;
}

export interface Thresholds {
  /** Fail when p95 latency exceeds this (ms). */
  p95Ms?: number;
  /** Fail when the share of failed requests exceeds this (percent). */
  errorRatePct?: number;
}

/** Outcome of one request. `ok` is false for transport errors, 4xx/5xx and failed tests. */
export interface RequestOutcome {
  timeMs: number;
  status: number | null;
  ok: boolean;
  error?: string;
  /** Shown instead of the number in the status table (e.g. gRPC "NOT_FOUND"). */
  statusLabel?: string;
}

export interface TimelinePoint {
  /** Seconds since the start. */
  second: number;
  requests: number;
  errors: number;
  p95Ms: number;
}

export interface LoadSnapshot {
  elapsedMs: number;
  total: number;
  failed: number;
  inFlight: number;
  rps: number;
  latency: { min: number; avg: number; p50: number; p90: number; p95: number; p99: number; max: number };
  statuses: Array<{ status: string; count: number }>;
  errors: Array<{ message: string; count: number }>;
  timeline: TimelinePoint[];
}

export interface LoadResult extends LoadSnapshot {
  cancelled: boolean;
  thresholds: Array<{ label: string; pass: boolean; actual: string }>;
  passed: boolean;
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

export function clampOptions(o: LoadOptions): LoadOptions {
  return {
    vus: Math.min(MAX_VUS, Math.max(1, Math.floor(o.vus) || 1)),
    durationMs: Math.min(MAX_DURATION_MS, Math.max(1000, Math.floor(o.durationMs) || 1000)),
    ...(o.maxRequests && o.maxRequests > 0 ? { maxRequests: Math.floor(o.maxRequests) } : {}),
    thinkMs: Math.max(0, Math.floor(o.thinkMs ?? 0)),
    rampUpMs: Math.max(0, Math.floor(o.rampUpMs ?? 0)),
  };
}

export function evaluateThresholds(s: LoadSnapshot, t: Thresholds): LoadResult['thresholds'] {
  const out: LoadResult['thresholds'] = [];
  if (t.p95Ms !== undefined) out.push({ label: `p95 < ${t.p95Ms} ms`, pass: s.total > 0 && s.latency.p95 < t.p95Ms, actual: `${Math.round(s.latency.p95)} ms` });
  if (t.errorRatePct !== undefined) {
    const rate = s.total ? (s.failed / s.total) * 100 : 0;
    out.push({ label: `errors < ${t.errorRatePct}%`, pass: s.total > 0 && rate < t.errorRatePct, actual: `${rate.toFixed(2)}%` });
  }
  return out;
}

class Stats {
  readonly started: number;
  total = 0;
  failed = 0;
  inFlight = 0;
  private latencies: number[] = [];
  private sum = 0;
  private min = Infinity;
  private max = 0;
  private statuses = new Map<string, number>();
  private errors = new Map<string, number>();
  private buckets = new Map<number, { requests: number; errors: number; latencies: number[] }>();

  constructor(private now: () => number) {
    this.started = now();
  }

  add(o: RequestOutcome, finishedAt: number) {
    this.total++;
    if (!o.ok) this.failed++;
    this.sum += o.timeMs;
    this.min = Math.min(this.min, o.timeMs);
    this.max = Math.max(this.max, o.timeMs);
    if (this.latencies.length < MAX_SAMPLES) this.latencies.push(o.timeMs);
    else {
      const j = Math.floor(Math.random() * this.total);
      if (j < MAX_SAMPLES) this.latencies[j] = o.timeMs;
    }
    const key = o.statusLabel ?? (o.status === null ? 'error' : String(o.status));
    this.statuses.set(key, (this.statuses.get(key) ?? 0) + 1);
    if (o.error) this.errors.set(o.error, (this.errors.get(o.error) ?? 0) + 1);
    const second = Math.floor((finishedAt - this.started) / 1000);
    const b = this.buckets.get(second) ?? { requests: 0, errors: 0, latencies: [] };
    b.requests++;
    if (!o.ok) b.errors++;
    if (b.latencies.length < 5000) b.latencies.push(o.timeMs);
    this.buckets.set(second, b);
  }

  snapshot(): LoadSnapshot {
    const elapsedMs = Math.max(1, this.now() - this.started);
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const lastSecond = Math.floor(elapsedMs / 1000);
    const timeline: TimelinePoint[] = [];
    for (let s = 0; s <= lastSecond; s++) {
      const b = this.buckets.get(s);
      timeline.push({ second: s, requests: b?.requests ?? 0, errors: b?.errors ?? 0, p95Ms: b ? percentile([...b.latencies].sort((x, y) => x - y), 95) : 0 });
    }
    return {
      elapsedMs,
      total: this.total,
      failed: this.failed,
      inFlight: this.inFlight,
      rps: this.total / (elapsedMs / 1000),
      latency: {
        min: this.total ? this.min : 0,
        avg: this.total ? this.sum / this.total : 0,
        p50: percentile(sorted, 50),
        p90: percentile(sorted, 90),
        p95: percentile(sorted, 95),
        p99: percentile(sorted, 99),
        max: this.max,
      },
      statuses: [...this.statuses.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([status, count]) => ({ status, count })),
      errors: [...this.errors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([message, count]) => ({ message, count })),
      timeline,
    };
  }
}

export interface LoadDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Called about twice a second with the running totals. */
  onProgress?: (s: LoadSnapshot) => void;
  signal?: { aborted: boolean };
}

/** Runs the test; `exec` sends one request (the index counts all requests from 0). */
export async function runLoad(options: LoadOptions, thresholds: Thresholds, exec: (index: number) => Promise<RequestOutcome>, deps: LoadDeps = {}): Promise<LoadResult> {
  const o = clampOptions(options);
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const stats = new Stats(now);
  const end = stats.started + o.durationMs;
  let issued = 0;
  const stop = () => deps.signal?.aborted || now() >= end || (o.maxRequests !== undefined && issued >= o.maxRequests);

  const ticker = deps.onProgress ? setInterval(() => deps.onProgress?.(stats.snapshot()), 500) : null;
  const user = async (n: number) => {
    if (o.rampUpMs && o.vus > 1) await sleep((o.rampUpMs * n) / o.vus);
    while (!stop()) {
      const index = issued++;
      stats.inFlight++;
      let outcome: RequestOutcome;
      try {
        outcome = await exec(index);
      } catch (e) {
        outcome = { timeMs: 0, status: null, ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      stats.inFlight--;
      stats.add(outcome, now());
      if (o.thinkMs && !stop()) await sleep(o.thinkMs);
    }
  };
  try {
    await Promise.all(Array.from({ length: o.vus }, (_, n) => user(n)));
  } finally {
    if (ticker) clearInterval(ticker);
  }
  const snap = stats.snapshot();
  const checks = evaluateThresholds(snap, thresholds);
  return { ...snap, cancelled: !!deps.signal?.aborted, thresholds: checks, passed: checks.every((c) => c.pass) && snap.total > 0 };
}

/** Outcome from an HTTP response: 4xx/5xx count as failures, as do failed tests. */
export function outcomeOf(status: number, timeMs: number, testsPassed = true): RequestOutcome {
  const ok = status < 400 && testsPassed;
  return { status, timeMs, ok, ...(ok ? {} : { error: status >= 400 ? `HTTP ${status}` : 'Tests failed' }) };
}

/** Outcome of a gRPC call: anything but OK (0) fails, as do failed tests. */
export function grpcOutcomeOf(code: number, codeName: string, timeMs: number, testsPassed = true): RequestOutcome {
  const ok = code === 0 && testsPassed;
  return { status: code, statusLabel: codeName, timeMs, ok, ...(ok ? {} : { error: code !== 0 ? codeName : 'Tests failed' }) };
}
