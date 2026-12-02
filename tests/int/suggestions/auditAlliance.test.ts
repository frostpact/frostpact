import { asc } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { idea, NOW, suggestionsEnv } from '../helpers/suggestionsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const rows = async () =>
  (await db.select().from(auditLog).orderBy(asc(auditLog.id))).map((r) => [r.action, r.allianceId]);

/** A suggestion row is the suggestion's alliance; who wrote an anonymous one is the Admins'. */
describe('the alliance of the log rows of the suggestions module', () => {
  it('gives a suggestion and its status its alliance, and none to the lookup of the author', async () => {
    const e = await suggestionsEnv(db);
    const author = await e.member('m1', e.abc.id, 'R1', '100000001');
    const suggestion = await e.service.create(author, { ...idea, anonymous: true }, NOW);
    await e.service.setStatus(e.admin, suggestion.id, 'under_review', 'Checking');
    await e.service.authorOf(e.admin, suggestion.id);
    expect(await rows()).toEqual([
      ['suggestion.create', e.abc.id],
      ['suggestion.status', e.abc.id],
      ['suggestion.author_lookup', null],
    ]);
  });
});
