import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { desc } from 'drizzle-orm';
import { auditLog } from '../../../src/core/db/schema.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import type { AllianceResult } from '../../../src/modules/admin/api/types.ts';
import { structureStrings } from '../../../src/modules/structure/strings.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const json = async <T>(res: Response, status = 200) => {
  expect(res.status).toBe(status);
  return (await res.json()) as T;
};
const rejected = (message: string) => ({ error: { code: 'rejected', message } });

describe('POST /api/admin/alliances', () => {
  it('adds an alliance with its roles and channels through AllianceService, as /alliance add', async () => {
    const e = await adminEnv(db);
    const root = await e.signIn('root');
    const res = await e.send('POST', '/api/admin/alliances', root, {
      tag: 'abc',
      name: ' Academy ',
      kind: 'academy',
      state: 1234,
    });
    const added = await json<AllianceResult>(res);
    expect(added.alliance).toMatchObject({
      tag: 'ABC',
      name: 'Academy',
      kind: 'academy',
      state: 1234,
      status: 'active',
      approvedMembers: 0,
    });
    expect(added.message).toMatch(/^✅ Alliance ABC added\.\n✅ Applied \d+ change\(s\)\.$/);
    expect([...e.gw.roles.values()].map((r) => r.name)).toEqual(
      expect.arrayContaining(['ABC', 'ABC R4', 'ABC R5']),
    );
    const [row] = await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1);
    expect(row).toMatchObject({
      action: 'alliance.add',
      target: 'ABC',
      allianceId: Number(added.alliance.id),
      details: { via: 'panel' },
    });
  });

  it('answers with the messages of /alliance add, and 403 to an R5', async () => {
    const e = await adminEnv(db);
    const root = await e.signIn('root');
    const add = (body: object) =>
      e.send('POST', '/api/admin/alliances', root, {
        tag: 'ABC',
        name: 'Academy',
        kind: 'academy',
        state: 1234,
        ...body,
      });
    expect(await json(await add({ tag: 'x' }), 422)).toEqual(rejected(structureStrings.invalidTag));
    expect(await json(await add({ kind: 'other' }), 422)).toEqual(rejected(structureStrings.invalidKind));
    expect(await json(await add({ state: 0 }), 422)).toEqual(rejected(structureStrings.invalidState));
    expect(await json(await add({ kind: 'main' }), 422)).toEqual(rejected(structureStrings.mainExists));
    expect(await json(await add({ tag: 'ELM', kind: 'sister' }), 422)).toEqual(
      rejected(structureStrings.allianceExists('ELM')),
    );
    const r5 = await e.send('POST', '/api/admin/alliances', await e.signIn('vik'), {
      tag: 'ABC',
      name: 'A',
      kind: 'sister',
      state: 1,
    });
    expect(await json(r5, 403)).toEqual({ error: { code: 'forbidden', message: coreStrings.noPermission } });
    expect((await e.send('POST', '/api/admin/alliances', root, { tag: 'ABC' })).status).toBe(400);
  });
});

describe('POST /api/admin/alliances/:id/archive', () => {
  it('archives an alliance by its id through AllianceService, once', async () => {
    const e = await adminEnv(db);
    const root = await e.signIn('root');
    const archived = await json<AllianceResult>(
      await e.send('POST', `/api/admin/alliances/${e.oak.id}/archive`, root),
    );
    expect(archived.alliance).toMatchObject({ tag: 'OAK', status: 'archived' });
    expect(archived.message).toBe(
      '🗄️ Alliance OAK archived. Its category is now read-only for R5s and Admins.',
    );
    const [row] = await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1);
    expect(row).toMatchObject({ action: 'alliance.archive', allianceId: e.oak.id });
    const again = await e.send('POST', `/api/admin/alliances/${e.oak.id}/archive`, root);
    expect(await json(again, 422)).toEqual(rejected(structureStrings.allianceNotFound('OAK')));
    expect(await json(await e.send('POST', '/api/admin/alliances/999/archive', root), 404)).toEqual({
      error: { code: 'not_found', message: 'Alliance not found.' },
    });
    const r4 = await e.send('POST', `/api/admin/alliances/${e.elm.id}/archive`, await e.signIn('dax'));
    expect(await json(r4, 403)).toEqual({ error: { code: 'forbidden', message: coreStrings.noPermission } });
  });
});
