import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyedQueue } from '../../../src/modules/bridge/queue.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('KeyedQueue', () => {
  it('runs the jobs of a key one at a time in order, the keys side by side, a failure only for its own job', async () => {
    const q = new KeyedQueue();
    const log: string[] = [];
    const a1 = q.run('a', async () => {
      await wait(30);
      log.push('a1');
      return 1;
    });
    const a2 = q.run('a', async () => {
      log.push('a2');
      throw new Error('boom');
    });
    const a3 = q.run('a', async () => {
      log.push('a3');
      return 3;
    });
    const b1 = q.run('b', async () => {
      log.push('b1');
      return 'b';
    });
    expect(await a1).toBe(1);
    await expect(a2).rejects.toThrow('boom');
    expect(await a3).toBe(3);
    expect(await b1).toBe('b');
    expect(log).toEqual(['b1', 'a1', 'a2', 'a3']);
    await q.idle();
  });
});

describe('KeyedQueue with a job that does not end', () => {
  afterEach(() => vi.useRealTimers());

  it('starts the next job of the key after the wait, says so once, and leaves the slow job running', async () => {
    vi.useFakeTimers();
    const late: [string, number][] = [];
    const q = new KeyedQueue({ timeoutMs: 1000, onTimeout: (key, ms) => void late.push([key, ms]) });
    let slowEnded = false;
    void q
      .run('a', () => new Promise<void>(() => undefined))
      .then(() => {
        slowEnded = true;
      });
    let nextRan = false;
    void q.run('a', async () => {
      nextRan = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(nextRan).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(nextRan).toBe(true);
    expect(late).toEqual([['a', 1000]]);
    expect(slowEnded).toBe(false);
    await q.idle();
  });

  it('clears the timer of a job that ends in time', async () => {
    vi.useFakeTimers();
    const q = new KeyedQueue({ timeoutMs: 1000 });
    expect(await q.run('a', async () => 1)).toBe(1);
    await q.idle();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives a job its own wait when asked (the recovery of a channel)', async () => {
    vi.useFakeTimers();
    const late: string[] = [];
    const q = new KeyedQueue({ timeoutMs: 1000, onTimeout: (key) => void late.push(key) });
    void q.run('a', () => new Promise<void>(() => undefined), 5000);
    let nextRan = false;
    void q.run('a', async () => {
      nextRan = true;
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(nextRan).toBe(false);
    await vi.advanceTimersByTimeAsync(4000);
    expect(nextRan).toBe(true);
    expect(late).toEqual(['a']);
  });
});
