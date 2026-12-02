import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { createLogger } from '../../../src/core/logger.ts';
import { openTestDb } from '../helpers/db.ts';

const handle = openTestDb();
afterAll(() => handle.close());

const SECRET = 'secret-nickname-5c1e';
const DUPLICATE = 'duplicate key value violates unique constraint "nick_probe_nick_key"';

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => expect.fail('the query did not fail'),
    (err: unknown) => err,
  );
}

function logged(err: unknown): { line: string; err: Record<string, unknown> } {
  const lines: string[] = [];
  createLogger('info', { write: (line: string) => lines.push(line) }).error({ err }, 'interaction failed');
  const line = lines.join('');
  return { line, err: (JSON.parse(line) as { err: Record<string, unknown> }).err };
}

describe('createLogger with the errors of real failed queries', () => {
  it('keeps the SQL and code of a unique violation, not the value Postgres quotes in detail', async () => {
    const err = await failure(() =>
      handle.db.transaction(async (tx) => {
        await tx.execute(sql`create temp table nick_probe (nick text unique) on commit drop`);
        await tx.execute(sql`insert into nick_probe values (${SECRET})`);
        await tx.execute(sql`insert into nick_probe values (${SECRET})`);
      }),
    );
    const { line, err: out } = logged(err);
    expect(line).not.toContain(SECRET);
    expect(out.type).toBe('DrizzleQueryError');
    expect(out.query).toBe('insert into nick_probe values ($1)');
    expect(out.message).toBe(`Failed query: insert into nick_probe values ($1): ${DUPLICATE}`);
    expect(out.cause).toEqual({ type: 'DatabaseError', code: '23505', message: DUPLICATE });
  });

  it('keeps the parameters out of a failed query outside a transaction', async () => {
    const err = await failure(() => handle.db.execute(sql`select ${SECRET}::text as nick, 1 / 0 as n`));
    const { line, err: out } = logged(err);
    expect(line).not.toContain(SECRET);
    expect(out.query).toBe('select $1::text as nick, 1 / 0 as n');
    expect(out.cause).toEqual({ type: 'DatabaseError', code: '22012', message: 'division by zero' });
  });
});
