import { describe, expect, it } from 'vitest';
import { clampOptions, MAX_VUS, outcomeOf, percentile, runLoad } from './loadTest';

/** Virtual clock: sleep advances time instantly. */
function clock() {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => void (t += ms) };
}

describe('load test engine', () => {
  it('percentiles', () => {
    const a = Array.from({ length: 100 }, (_, i) => i + 1);
    expect([percentile(a, 50), percentile(a, 95), percentile(a, 99), percentile([], 50)]).toEqual([50, 95, 99, 0]);
  });

  it('clamps options', () => {
    expect(clampOptions({ vus: 1000, durationMs: 10 })).toMatchObject({ vus: MAX_VUS, durationMs: 1000 });
  });

  it('runs N users for the duration and summarises', async () => {
    const c = clock();
    let inFlight = 0;
    let peak = 0;
    const res = await runLoad(
      { vus: 5, durationMs: 2000 },
      { p95Ms: 120, errorRatePct: 5 },
      async (i) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await Promise.resolve();
        c.advance(10); // each request takes 10 ms of virtual time
        inFlight--;
        return i % 10 === 9 ? outcomeOf(500, 100) : outcomeOf(200, 50);
      },
      { now: c.now, sleep: c.sleep },
    );
    expect(peak).toBe(5);
    expect(res.total).toBeGreaterThan(100);
    expect(res.failed).toBe(Math.floor(res.total / 10) + (res.total % 10 === 10 ? 1 : 0));
    expect(res.latency).toMatchObject({ min: 50, max: 100, p50: 50 });
    expect(res.statuses.map((s) => s.status)).toEqual(['200', '500']);
    expect(res.errors[0]).toMatchObject({ message: 'HTTP 500' });
    expect(res.timeline.length).toBeGreaterThanOrEqual(2);
    // 10% errors break the 5% threshold; p95 (100 ms) is under 120 ms.
    expect(res.thresholds).toEqual([
      { label: 'p95 < 120 ms', pass: true, actual: '100 ms' },
      { label: 'errors < 5%', pass: false, actual: expect.stringMatching(/^\d+\.\d{2}%$/) },
    ]);
    expect(res.passed).toBe(false);
  });

  it('stops at maxRequests, on cancel, and records thrown errors', async () => {
    const c = clock();
    const limited = await runLoad({ vus: 3, durationMs: 60_000, maxRequests: 7 }, {}, async () => (c.advance(1), outcomeOf(200, 1)), { now: c.now, sleep: c.sleep });
    expect(limited.total).toBe(7);
    expect(limited.passed).toBe(true);

    const signal = { aborted: false };
    const cancelled = await runLoad(
      { vus: 2, durationMs: 60_000 },
      {},
      async (i) => {
        c.advance(5);
        if (i === 3) signal.aborted = true;
        if (i === 1) throw new Error('ECONNRESET');
        return outcomeOf(200, 5);
      },
      { now: c.now, sleep: c.sleep, signal },
    );
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.total).toBeLessThan(10);
    expect(cancelled.errors).toEqual([{ message: 'ECONNRESET', count: 1 }]);
    expect(cancelled.statuses).toContainEqual({ status: 'error', count: 1 });
  });

  it('ramps users up over time', async () => {
    const c = clock();
    const sleeps: number[] = [];
    await runLoad({ vus: 4, durationMs: 1000, rampUpMs: 400, maxRequests: 4 }, {}, async () => outcomeOf(200, 1), {
      now: c.now,
      sleep: async (ms) => (sleeps.push(ms), c.sleep(ms)),
    });
    expect(sleeps.slice(0, 4)).toEqual([0, 100, 200, 300]);
  });
});
