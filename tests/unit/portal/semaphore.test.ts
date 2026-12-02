import { describe, expect, it } from 'vitest';
import { Semaphore } from '../../../src/modules/portal/push/semaphore.ts';

/** A work that ends when the test says so. */
function gate() {
  let release!: () => void;
  const open = new Promise<void>((resolve) => (release = resolve));
  return { open, release };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('Semaphore', () => {
  it('never runs more than the size at once and starts the works in the order they came', async () => {
    const sem = new Semaphore(8);
    const gates = Array.from({ length: 20 }, gate);
    const started: number[] = [];
    let active = 0;
    let max = 0;
    const work = (i: number) => async () => {
      started.push(i);
      active++;
      max = Math.max(max, active);
      await gates[i]?.open;
      active--;
      return i;
    };
    // Two callers: all the works of A are asked before those of B.
    const callerA = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18].map((i) => sem.run(work(i)));
    const callerB = [1, 3, 5, 7, 9, 11, 13, 15, 17, 19].map((i) => sem.run(work(i)));
    await tick();
    expect(started).toHaveLength(8);
    for (let i = 0; i < 20; i++) {
      gates[i]?.release();
      await tick();
    }
    const results = await Promise.all([...callerA, ...callerB]);
    expect(results).toHaveLength(20);
    expect(max).toBe(8);
    // They start in the order they were asked: A first, then B.
    expect(started).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);
  });

  it('frees the place of a work that throws and starts the next one', async () => {
    const sem = new Semaphore(1);
    const first = gate();
    const failing = sem.run(async () => {
      await first.open;
      throw new Error('boom');
    });
    const next = sem.run(async () => 'next');
    first.release();
    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('next');
    await expect(sem.run(async () => 'again')).resolves.toBe('again');
  });

  it('hands a freed place to who waits: a run() made in the same tick as the release does not overtake', async () => {
    const sem = new Semaphore(2);
    const gateA = gate();
    const gateB = gate();
    const gateWaiting = gate();
    const gateLate = gate();
    const started: string[] = [];
    let active = 0;
    let max = 0;
    const track = async (name: string, g: ReturnType<typeof gate>) => {
      started.push(name);
      active++;
      max = Math.max(max, active);
      await g.open;
      active--;
    };
    let late: Promise<void> | null = null;
    const a = sem.run(() => track('a', gateA));
    // B asks for a place of its own at the very step in which A lets its place go.
    const b = sem.run(async () => {
      started.push('b');
      active++;
      max = Math.max(max, active);
      await gateB.open;
      // One step later than the release of A: after its `finally`, before the waiting one starts.
      await Promise.resolve();
      late = sem.run(() => track('late', gateLate));
      active--;
    });
    const waiting = sem.run(() => track('waiting', gateWaiting));
    await tick();
    expect(started).toEqual(['a', 'b']);
    gateA.release();
    gateB.release();
    await tick();
    gateWaiting.release();
    gateLate.release();
    await Promise.all([a, b, waiting, late]);
    expect(started).toEqual(['a', 'b', 'waiting', 'late']);
    expect(max).toBe(2);
  });
});
