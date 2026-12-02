import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startHeartbeat } from '../../../src/core/health.ts';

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

describe('startHeartbeat', () => {
  it('writes the heartbeat file only while healthy', async () => {
    const path = tempPath();
    let healthy = false;
    const stop = startHeartbeat({ path, intervalMs: 10, isHealthy: async () => healthy, logger });
    await new Promise((r) => setTimeout(r, 40));
    expect(existsSync(path)).toBe(false);
    healthy = true;
    await vi.waitFor(() => expect(existsSync(path)).toBe(true));
    await stop();
  });

  it('pings the push URL when one is configured', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    const stop = startHeartbeat({
      path: tempPath(),
      intervalMs: 10,
      isHealthy: async () => true,
      pushUrl: 'https://kuma.example/api/push/abc',
      logger,
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await stop();
  });

  it('never runs two health checks at once, and a check slower than the interval is not healthy', async () => {
    vi.useFakeTimers();
    try {
      const path = tempPath();
      let calls = 0;
      const stop = startHeartbeat({
        path,
        intervalMs: 50,
        isHealthy: () => {
          calls++;
          return new Promise<boolean>(() => undefined);
        },
        logger,
      });
      // Every beat before 150 ms finds the check pending: it is abandoned only after 3 intervals.
      await vi.advanceTimersByTimeAsync(149);
      expect(calls).toBe(1);
      expect(existsSync(path)).toBe(false);
      // The beat in flight gives up on the pending check after one interval: then the stop is over.
      const stopped = stop();
      await vi.advanceTimersByTimeAsync(50);
      await stopped;
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a new health check once one has been pending for three intervals', async () => {
    const path = tempPath();
    const lines: string[] = [];
    let calls = 0;
    const stop = startHeartbeat({
      path,
      intervalMs: 10,
      isHealthy: () => {
        calls++;
        return calls === 1 ? new Promise<boolean>(() => undefined) : Promise.resolve(true);
      },
      logger: pino({ level: 'warn' }, { write: (line: string) => void lines.push(line) }),
    });
    await vi.waitFor(() => expect(existsSync(path)).toBe(true));
    await stop();
    expect(lines.map((line) => (JSON.parse(line) as { msg: string }).msg)).toEqual([
      'health check still pending: starting a new one',
    ]);
  });

  it('keeps the new health check when an abandoned one settles late', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      let settleFirst: (healthy: boolean) => void = () => undefined;
      const stop = startHeartbeat({
        path: tempPath(),
        intervalMs: 10,
        isHealthy: () => {
          calls++;
          if (calls === 1) return new Promise<boolean>((resolve) => (settleFirst = resolve));
          return new Promise<boolean>(() => undefined);
        },
        logger,
      });
      await vi.advanceTimersByTimeAsync(30);
      expect(calls).toBe(2);
      // The first check answers after it was abandoned: the second one stays the live check.
      settleFirst(false);
      await vi.advanceTimersByTimeAsync(25);
      expect(calls).toBe(2);
      await vi.advanceTimersByTimeAsync(15);
      expect(calls).toBe(3);
      // The beat in flight gives up on the pending check after one interval: then the stop is over.
      const stopped = stop();
      await vi.advanceTimersByTimeAsync(10);
      await stopped;
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes the heartbeat once a slow health check answers healthy', async () => {
    const path = tempPath();
    // Slower than one interval, faster than the three after which a check is abandoned.
    const stop = startHeartbeat({
      path,
      intervalMs: 30,
      isHealthy: () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 45)),
      logger,
    });
    await vi.waitFor(() => expect(existsSync(path)).toBe(true));
    await stop();
  });

  it('stops only once the beat in flight is over, and that beat writes nothing', async () => {
    const path = tempPath();
    let answer: (healthy: boolean) => void = () => undefined;
    const stop = startHeartbeat({
      path,
      intervalMs: 1000,
      isHealthy: () => new Promise<boolean>((resolve) => (answer = resolve)),
      logger,
    });
    let over = false;
    const stopped = stop().then(() => {
      over = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    // The first beat is still waiting for its health check.
    expect(over).toBe(false);
    answer(true);
    await stopped;
    expect(existsSync(path)).toBe(false);
  });
});
