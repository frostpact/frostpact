import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createDb, pingDb, PING_TIMEOUT_MS } from '../../../src/core/db/client.ts';

describe('createDb', () => {
  // Three transactions wait for Discord while holding a connection (ticket and suggestion attach, status change):
  // the pool has room for them and for the rest of the bot.
  it('opens a pool of up to 10 connections', async () => {
    const handle = createDb('postgres://frostpact:frostpact@127.0.0.1:1/none');
    expect((handle.pool as unknown as { options: { max: number } }).options.max).toBe(10);
    await handle.close();
  });
});

describe('pingDb', () => {
  it('asks the database with a timeout, and answers false when the query fails', async () => {
    const configs: unknown[] = [];
    const answering = {
      query: async (config: unknown) => {
        configs.push(config);
        return { rows: [] };
      },
    } as unknown as pg.Pool;
    expect(await pingDb(answering, 1234)).toBe(true);
    expect(await pingDb(answering)).toBe(true);
    expect(configs).toEqual([
      { text: 'select 1', query_timeout: 1234 },
      { text: 'select 1', query_timeout: PING_TIMEOUT_MS },
    ]);
    const failing = {
      query: async () => {
        throw new Error('Query read timeout');
      },
    } as unknown as pg.Pool;
    expect(await pingDb(failing)).toBe(false);
  });
});
