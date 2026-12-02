import { describe, expect, it } from 'vitest';
import { LockGate } from '../../../src/modules/events/lockGate.ts';

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('LockGate', () => {
  it('runs the work on one key one at a time, in the order it arrived', async () => {
    const gate = new LockGate(3);
    const order: string[] = [];
    let running = 0;
    let most = 0;
    const step = (name: string) =>
      gate.run(7, async () => {
        running += 1;
        most = Math.max(most, running);
        order.push(`${name} start`);
        await tick();
        order.push(`${name} end`);
        running -= 1;
        return name;
      });
    expect(await Promise.all([step('a'), step('b'), step('c')])).toEqual(['a', 'b', 'c']);
    expect(most).toBe(1);
    expect(order).toEqual(['a start', 'a end', 'b start', 'b end', 'c start', 'c end']);
  });

  it('runs at most `slots` keys at once', async () => {
    const gate = new LockGate(2);
    let running = 0;
    let most = 0;
    await Promise.all(
      [1, 2, 3, 4, 5].map((key) =>
        gate.run(key, async () => {
          running += 1;
          most = Math.max(most, running);
          await tick();
          running -= 1;
        }),
      ),
    );
    expect(most).toBe(2);
  });

  it('gives a failure to its caller only, and the next work on the key still runs', async () => {
    const gate = new LockGate(1);
    const failed = gate.run(1, async () => {
      throw new Error('boom');
    });
    const next = gate.run(1, async () => 'ran');
    const other = gate.run(2, async () => 'other');
    await expect(failed).rejects.toThrow('boom');
    expect(await next).toBe('ran');
    expect(await other).toBe('other');
  });

  it('refuses fewer than one slot', () => {
    expect(() => new LockGate(0)).toThrow(RangeError);
  });
});
