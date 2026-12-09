import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { failingParts, startHealthMonitor, type HealthProbe } from '../../../src/core/health.ts';

const logger = pino({ level: 'silent' });
const dirs: string[] = [];
const tempPath = () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-hb-'));
  dirs.push(dir);
  return join(dir, 'heartbeat');
};
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Ready and connected to Discord unless told otherwise; the database as given. */
function probe(
  database: HealthProbe['database'],
  parts: Partial<Pick<HealthProbe, 'ready' | 'discord'>> = {},
): HealthProbe {
  return { ready: () => true, discord: () => true, database, ...parts };
}

const AT = expect.any(Number);
const HEALTHY = { ok: true, ready: true, discord: true, database: true, at: AT };

describe('startHealthMonitor', () => {
  it('has no result before the first check is over, then keeps the last one', async () => {
    let answer: (up: boolean) => void = () => undefined;
    const monitor = startHealthMonitor({
      intervalMs: 1000,
      probe: probe(() => new Promise<boolean>((resolve) => (answer = resolve))),
      logger,
    });
    expect(monitor.current()).toBeNull();
    answer(true);
    await vi.waitFor(() => expect(monitor.current()).toEqual(HEALTHY));
    await monitor.stop();
  });

  it('stamps each check with the time of the clock it is given', async () => {
    const monitor = startHealthMonitor({
      intervalMs: 1000,
      probe: probe(async () => true),
      logger,
      now: () => 1_700_000_000_000,
    });
    await vi.waitFor(() => expect(monitor.current()?.at).toBe(1_700_000_000_000));
    await monitor.stop();
  });

  it('says which part failed', async () => {
    const monitor = startHealthMonitor({
      intervalMs: 1000,
      probe: probe(async () => true, { discord: () => false }),
      logger,
    });
    await vi.waitFor(() => expect(monitor.current()).not.toBeNull());
    const state = monitor.current()!;
    expect(state).toEqual({ ok: false, ready: true, discord: false, database: true, at: AT });
    expect(failingParts(state)).toEqual(['discord']);
    expect(failingParts({ ok: false, ready: false, discord: false, database: false, at: 0 })).toEqual([
      'ready',
      'discord',
      'database',
    ]);
    await monitor.stop();
  });

  it('writes the heartbeat file only while healthy', async () => {
    const path = tempPath();
    let healthy = false;
    const monitor = startHealthMonitor({
      heartbeatPath: path,
      intervalMs: 10,
      probe: probe(async () => healthy),
      logger,
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(existsSync(path)).toBe(false);
    healthy = true;
    await vi.waitFor(() => expect(existsSync(path)).toBe(true));
    await monitor.stop();
  });

  it('writes no heartbeat file while the start is not over, even with Discord and the database up', async () => {
    const path = tempPath();
    const monitor = startHealthMonitor({
      heartbeatPath: path,
      intervalMs: 10,
      probe: probe(async () => true, { ready: () => false }),
      logger,
    });
    await vi.waitFor(() => expect(monitor.current()?.ready).toBe(false));
    await new Promise((r) => setTimeout(r, 30));
    expect(existsSync(path)).toBe(false);
    await monitor.stop();
  });

  it('pings the push URL when one is configured', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    const monitor = startHealthMonitor({
      heartbeatPath: tempPath(),
      intervalMs: 10,
      probe: probe(async () => true),
      pushUrl: 'https://kuma.example/api/push/abc',
      logger,
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await monitor.stop();
  });

  it('counts a database check that throws as down, and logs it', async () => {
    const lines: string[] = [];
    const monitor = startHealthMonitor({
      intervalMs: 1000,
      probe: probe(async () => {
        throw new Error('connection refused');
      }),
      logger: pino({ level: 'warn' }, { write: (line: string) => void lines.push(line) }),
    });
    await vi.waitFor(() =>
      expect(monitor.current()).toEqual({ ok: false, ready: true, discord: true, database: false, at: AT }),
    );
    await monitor.stop();
    expect(lines.map((line) => (JSON.parse(line) as { msg: string }).msg)).toEqual(['health check failed']);
  });

  it('never runs two database checks at once, and one slower than the interval counts the database as down', async () => {
    vi.useFakeTimers();
    try {
      const path = tempPath();
      let calls = 0;
      const monitor = startHealthMonitor({
        heartbeatPath: path,
        intervalMs: 50,
        probe: probe(() => {
          calls++;
          return new Promise<boolean>(() => undefined);
        }),
        logger,
      });
      // The first check gives up on the pending query after one interval: the database counts as down.
      await vi.advanceTimersByTimeAsync(50);
      expect(monitor.current()).toEqual({ ok: false, ready: true, discord: true, database: false, at: AT });
      // Every check before 150 ms finds the query pending: it is abandoned only after 3 intervals.
      await vi.advanceTimersByTimeAsync(99);
      expect(calls).toBe(1);
      expect(existsSync(path)).toBe(false);
      // The check in flight gives up on the pending query after one interval: then the stop is over.
      const stopped = monitor.stop();
      await vi.advanceTimersByTimeAsync(50);
      await stopped;
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a new database check once one has been pending for three intervals', async () => {
    const path = tempPath();
    const lines: string[] = [];
    let calls = 0;
    const monitor = startHealthMonitor({
      heartbeatPath: path,
      intervalMs: 10,
      probe: probe(() => {
        calls++;
        return calls === 1 ? new Promise<boolean>(() => undefined) : Promise.resolve(true);
      }),
      logger: pino({ level: 'warn' }, { write: (line: string) => void lines.push(line) }),
    });
    await vi.waitFor(() => expect(existsSync(path)).toBe(true));
    await monitor.stop();
    expect(lines.map((line) => (JSON.parse(line) as { msg: string }).msg)).toEqual([
      'health check still pending: starting a new one',
    ]);
  });

  it('keeps the new database check when an abandoned one settles late', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      let settleFirst: (up: boolean) => void = () => undefined;
      const monitor = startHealthMonitor({
        heartbeatPath: tempPath(),
        intervalMs: 10,
        probe: probe(() => {
          calls++;
          if (calls === 1) return new Promise<boolean>((resolve) => (settleFirst = resolve));
          return new Promise<boolean>(() => undefined);
        }),
        logger,
      });
      await vi.advanceTimersByTimeAsync(30);
      expect(calls).toBe(2);
      // The first query answers after it was abandoned: the second one stays the live query.
      settleFirst(false);
      await vi.advanceTimersByTimeAsync(25);
      expect(calls).toBe(2);
      await vi.advanceTimersByTimeAsync(15);
      expect(calls).toBe(3);
      // The check in flight gives up on the pending query after one interval: then the stop is over.
      const stopped = monitor.stop();
      await vi.advanceTimersByTimeAsync(10);
      await stopped;
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes the heartbeat once a slow database check answers up', async () => {
    const path = tempPath();
    // Slower than one interval, faster than the three after which a query is abandoned.
    const monitor = startHealthMonitor({
      heartbeatPath: path,
      intervalMs: 30,
      probe: probe(() => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 45))),
      logger,
    });
    await vi.waitFor(() => expect(existsSync(path)).toBe(true));
    await monitor.stop();
  });

  it('stops only once the check in flight is over, and that check changes nothing', async () => {
    const path = tempPath();
    let answer: (up: boolean) => void = () => undefined;
    const monitor = startHealthMonitor({
      heartbeatPath: path,
      intervalMs: 1000,
      probe: probe(() => new Promise<boolean>((resolve) => (answer = resolve))),
      logger,
    });
    let over = false;
    const stopped = monitor.stop().then(() => {
      over = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    // The first check is still waiting for the database.
    expect(over).toBe(false);
    answer(true);
    await stopped;
    expect(existsSync(path)).toBe(false);
    expect(monitor.current()).toBeNull();
  });
});
