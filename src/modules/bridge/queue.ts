/** How long one job holds its key before the next one may start: a delivery at worst takes about 235 s. */
export const JOB_TIMEOUT_MS = 5 * 60_000;

export interface KeyedQueueOptions {
  /** The wait after which the next job of the key starts even if this one has not ended. */
  timeoutMs?: number;
  /** Told once for each job that ran past its wait (a warning in the log). */
  onTimeout?: (key: string, ms: number) => void;
}

/**
 * One promise chain per key: the jobs of a key run one at a time, in order; the keys run side by side.
 * A job that does not end within its wait no longer holds the key: the next one starts and the slow one goes on by
 * itself, so a query or a call that hangs blocks its channel for minutes, not until the restart. The caller of
 * the slow job still waits for its result.
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly timeoutMs: number;
  private readonly onTimeout: (key: string, ms: number) => void;

  constructor(opts: KeyedQueueOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? JOB_TIMEOUT_MS;
    this.onTimeout = opts.onTimeout ?? (() => undefined);
  }

  run<T>(key: string, job: () => Promise<T>, timeoutMs = this.timeoutMs): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(job);
    const tail = previous.then(() => this.heldFor(result, key, timeoutMs));
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  /** Settles when the job settles or after `ms`, whichever comes first; the timer never outlives the job. */
  private heldFor(result: Promise<unknown>, key: string, ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.onTimeout(key, ms);
        resolve();
      }, ms);
      timer.unref();
    });
    const done = result.then(
      () => undefined,
      () => undefined,
    );
    return Promise.race([done, late]).finally(() => clearTimeout(timer));
  }

  /** Every job queued so far is done, or past its wait (the tests, the shutdown). */
  async idle(): Promise<void> {
    while (this.tails.size > 0) await Promise.all([...this.tails.values()]);
  }
}
