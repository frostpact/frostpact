/**
 * Puts the actions that take the database lock of an event in line inside the process.
 *
 * The lock of an event holds a pool connection while its work runs, and the work takes other connections from the
 * same pool. With as many holders and waiters as connections, every work waits for a connection that never frees up,
 * until the pool gives up (10 actions at once on a pool of 10, reproduced in tests/int/events/eventRepo.test.ts).
 *
 * Here the actions on one key wait for each other holding no connection, in the order they arrived, and at most
 * `slots` keys run at once. With fewer slots than connections, the pool always keeps some for the work.
 */
export class LockGate {
  private readonly slots: number;
  private busy = 0;
  private readonly waiting: (() => void)[] = [];
  /** The last action in line for each key; it is removed when nothing is behind it. */
  private readonly tails = new Map<number, Promise<void>>();

  constructor(slots: number) {
    if (!Number.isInteger(slots) || slots < 1)
      throw new RangeError(`a lock gate needs at least one slot, got ${slots}`);
    this.slots = slots;
  }

  async run<T>(key: number, work: () => Promise<T>): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    const done = Promise.withResolvers<void>();
    const tail = before.then(() => done.promise);
    this.tails.set(key, tail);
    try {
      await before;
      await this.take();
      try {
        return await work();
      } finally {
        this.give();
      }
    } finally {
      done.resolve();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }

  private async take(): Promise<void> {
    if (this.busy < this.slots) {
      this.busy += 1;
      return;
    }
    const turn = Promise.withResolvers<void>();
    this.waiting.push(turn.resolve);
    await turn.promise;
  }

  /** Hands the slot to the next action waiting for one, or frees it. */
  private give(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.busy -= 1;
  }
}
