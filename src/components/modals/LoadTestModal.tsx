import { Gauge, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { MAX_DURATION_MS, MAX_VUS, type LoadResult, type LoadSnapshot, type TimelinePoint } from '../../lib/loadTest';
import { platformName } from '../../lib/platform';
import { startLoadTest, type LoadHandle } from '../../store/loadRunner';
import { useActiveTab } from '../../store/useTabStore';
import { useUiStore } from '../../store/useUiStore';
import { formatMs, METHOD_TEXT, shortMethod } from '../common/methodColors';
import { Button } from '../common/ui';
import { Modal } from './Modal';

export function LoadTestModal() {
  const open = useUiStore((s) => s.modal === 'load');
  if (!open) return null;
  return <LoadTest />;
}

const digits = (v: string) => v.replace(/[^0-9]/g, '');

function NumberField({ label, value, onChange, unit, disabled, placeholder }: { label: string; value: string; onChange(v: string): void; unit?: string; disabled: boolean; placeholder?: string }) {
  return (
    <label className="flex items-center gap-2 text-secondary">
      {label}
      <input
        value={value}
        disabled={disabled}
        inputMode="numeric"
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => onChange(digits(e.target.value))}
        className="h-6 w-14 rounded-sm border border-border bg-elevated px-1.5 text-right font-code text-[12px] outline-none placeholder:text-muted focus:border-accent"
      />
      {unit && <span className="font-mono text-[11px] text-muted">{unit}</span>}
    </label>
  );
}

function Stat({ label, value, tone = 'text-fg' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex min-w-[96px] flex-col gap-0.5 rounded-md border border-border bg-surface px-3 py-2">
      <span className={`font-code text-[18px] ${tone}`}>{value}</span>
      <span className="text-[11px] text-muted">{label}</span>
    </div>
  );
}

/** Requests per second as bars, p95 latency as a line. */
function Chart({ points, slots }: { points: TimelinePoint[]; slots: number }) {
  const w = 820;
  const h = 120;
  if (points.length === 0) return <div className="h-[120px]" />;
  const maxReq = Math.max(1, ...points.map((p) => p.requests));
  const maxP95 = Math.max(1, ...points.map((p) => p.p95Ms));
  const bw = w / Math.max(points.length, slots, 10);
  // Seconds without responses have no latency: leave them out of the p95 line.
  const line = points.flatMap((p, i) => (p.requests ? [`${(i + 0.5) * bw},${h - (p.p95Ms / maxP95) * (h - 8) - 4}`] : [])).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-[120px] w-full" role="img" aria-label="Requests per second and p95 latency over time">
      {points.map((p, i) => {
        const bh = (p.requests / maxReq) * (h - 8);
        const eh = p.requests ? (p.errors / p.requests) * bh : 0;
        return (
          <g key={p.second}>
            <rect x={i * bw + 1} y={h - bh} width={Math.max(1, bw - 2)} height={bh - eh} className="fill-accent/40" />
            {eh > 0 && <rect x={i * bw + 1} y={h - eh} width={Math.max(1, bw - 2)} height={eh} className="fill-danger/70" />}
          </g>
        );
      })}
      <polyline points={line} fill="none" strokeWidth={1.5} className="stroke-warning" />
    </svg>
  );
}

function LoadTest() {
  const close = useUiStore((s) => s.closeModal);
  const tab = useActiveTab();
  const [vus, setVus] = useState('10');
  const [duration, setDuration] = useState('30');
  const [rampUp, setRampUp] = useState('');
  const [think, setThink] = useState('');
  const [p95, setP95] = useState('');
  const [errorRate, setErrorRate] = useState('');
  const [snap, setSnap] = useState<LoadSnapshot | null>(null);
  const [result, setResult] = useState<LoadResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const handle = useRef<LoadHandle | null>(null);
  const running = snap !== null && result === null && error === null;
  const http = (tab.request.protocol ?? 'http') === 'http' || tab.request.protocol === 'grpc';

  useEffect(() => () => handle.current?.cancel(), []);

  const start = () => {
    setResult(null);
    setError(null);
    setSnap({ elapsedMs: 0, total: 0, failed: 0, inFlight: 0, rps: 0, latency: { min: 0, avg: 0, p50: 0, p90: 0, p95: 0, p99: 0, max: 0 }, statuses: [], errors: [], timeline: [] });
    handle.current = startLoadTest(
      tab.id,
      {
        vus: Number(vus) || 1,
        durationMs: (Number(duration) || 1) * 1000,
        rampUpMs: (Number(rampUp) || 0) * 1000,
        thinkMs: Number(think) || 0,
      },
      { ...(p95 ? { p95Ms: Number(p95) } : {}), ...(errorRate ? { errorRatePct: Number(errorRate) } : {}) },
      setSnap,
    );
    handle.current.done.then(
      (r) => {
        setSnap(r);
        setResult(r);
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  };

  const s = result ?? snap;
  const failPct = s && s.total ? (s.failed / s.total) * 100 : 0;
  const durationS = Number(duration) || 0;

  return (
    <Modal
      title={
        <>
          Load Test
          <span className={`font-mono text-[11px] font-semibold ${METHOD_TEXT[tab.request.method]}`}>{shortMethod(tab.request.method)}</span>
          <span className="truncate font-normal text-secondary">{tab.name}</span>
        </>
      }
      onClose={() => {
        handle.current?.cancel();
        close();
      }}
      width={880}
      height={640}
      padded={false}
      footerLeft={
        result ? (
          <span className={`font-mono text-[11px] ${result.passed ? 'text-success' : 'text-danger'}`}>
            {result.cancelled ? 'Stopped' : result.passed ? 'Passed' : 'Failed'} · {result.total} requests in {formatMs(result.elapsedMs)}
          </span>
        ) : running && s ? (
          <span className="font-mono text-[11px] text-secondary">
            {Math.min(durationS, Math.floor(s.elapsedMs / 1000))} / {durationS} s · {s.inFlight} in flight
          </span>
        ) : (
          <span className="text-[11px] text-muted">
            Sends this request repeatedly. Only test servers you own or may load.
          </span>
        )
      }
      footer={
        <>
          <Button
            onClick={() => {
              handle.current?.cancel();
              close();
            }}
          >
            Close
          </Button>
          {running ? (
            <Button variant="danger" onClick={() => handle.current?.cancel()}>
              <Square size={11} strokeWidth={2} /> Stop
            </Button>
          ) : (
            <Button variant="primary" onClick={start} disabled={!http || !tab.request.url.trim()}>
              <Gauge size={12} strokeWidth={2} /> {result ? 'Run Again' : 'Start'}
            </Button>
          )}
        </>
      }
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-auto">
        <div className="flex min-h-[34px] shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-surface px-3 py-1">
          <NumberField label="Virtual users" value={vus} onChange={(v) => setVus(v && Number(v) > MAX_VUS ? String(MAX_VUS) : v)} disabled={running} />
          <NumberField label="Duration" value={duration} onChange={(v) => setDuration(v && Number(v) > MAX_DURATION_MS / 1000 ? String(MAX_DURATION_MS / 1000) : v)} unit="s" disabled={running} />
          <NumberField label="Ramp-up" value={rampUp} onChange={setRampUp} unit="s" disabled={running} placeholder="0" />
          <NumberField label="Think time" value={think} onChange={setThink} unit="ms" disabled={running} placeholder="0" />
          <span className="text-muted">Pass if</span>
          <NumberField label="p95 below" value={p95} onChange={setP95} unit="ms" disabled={running} placeholder="—" />
          <NumberField label="errors below" value={errorRate} onChange={setErrorRate} unit="%" disabled={running} placeholder="—" />
        </div>
        {!http && <div className="px-3 py-2 text-danger">Load tests run HTTP and gRPC requests (not WebSocket or SSE).</div>}
        {platformName === 'web' && (
          <div className="border-b border-border px-3 py-1.5 text-[11px] text-muted">
            In the browser every request goes through the proxy and the browser allows about 6 connections to it at a time; use the desktop app or the CLI for higher concurrency.
          </div>
        )}
        {error && <div className="px-3 py-2 text-danger" role="alert">{error}</div>}
        {s && (
          <div className="flex flex-col gap-3 p-3">
            <div className="flex flex-wrap gap-2">
              <Stat label="requests" value={String(s.total)} />
              <Stat label="requests / s" value={s.rps.toFixed(1)} />
              <Stat label="failed" value={`${failPct.toFixed(1)}%`} tone={s.failed ? 'text-danger' : 'text-success'} />
              <Stat label="p50" value={formatMs(s.latency.p50)} />
              <Stat label="p95" value={formatMs(s.latency.p95)} tone="text-warning" />
              <Stat label="p99" value={formatMs(s.latency.p99)} />
            </div>
            <div className="rounded-md border border-border p-2">
              <div className="mb-1 flex items-center gap-3 text-[11px] text-muted">
                <span>Per second</span>
                <span className="flex items-center gap-1"><span className="inline-block size-2 bg-accent/40" /> requests</span>
                <span className="flex items-center gap-1"><span className="inline-block size-2 bg-danger/70" /> failed</span>
                <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-3 bg-warning" /> p95</span>
              </div>
              <Chart points={s.timeline} slots={durationS} />
            </div>
            <div className="grid grid-cols-3 gap-3 font-code text-[12px]">
              <div className="flex flex-col gap-1">
                <span className="label-caps">Latency</span>
                {(['min', 'avg', 'p50', 'p90', 'p95', 'p99', 'max'] as const).map((k) => (
                  <span key={k} className="flex justify-between text-secondary">
                    <span className="text-muted">{k}</span>
                    {formatMs(s.latency[k])}
                  </span>
                ))}
              </div>
              <div className="flex flex-col gap-1">
                <span className="label-caps">Status codes</span>
                {s.statuses.map((st) => (
                  <span key={st.status} className="flex justify-between text-secondary">
                    <span className={st.status === 'error' || Number(st.status) >= 400 || (/^[A-Z_]+$/.test(st.status) && st.status !== 'OK') ? 'text-danger' : 'text-success'}>{st.status}</span>
                    {st.count}
                  </span>
                ))}
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="label-caps">{result?.thresholds.length ? 'Thresholds' : 'Errors'}</span>
                {result?.thresholds.map((t) => (
                  <span key={t.label} className={t.pass ? 'text-success' : 'text-danger'}>
                    {t.pass ? '✓' : '✗'} {t.label} <span className="text-muted">({t.actual})</span>
                  </span>
                ))}
                {s.errors.map((e) => (
                  <span key={e.message} className="truncate text-danger" title={e.message}>
                    {e.count}× {e.message}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
