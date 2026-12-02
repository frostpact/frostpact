import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { SettingsInfo } from '../../../src/modules/admin/api/types.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

describe('GET /api/admin/settings', () => {
  it('gives the staff the limits of the bot, the catalog of the events and who can do what', async () => {
    const e = await adminEnv(db);
    const res = await e.get('/api/admin/settings', await e.signIn('dax'));
    expect(res.status).toBe(200);
    const info = (await res.json()) as SettingsInfo;
    expect(info.limits).toEqual({
      pollEveryMin: 20,
      maxNewCodesPerPoll: 10,
      maxAttempts: 3,
      backfillDays: 14,
      maxReminders: 5,
      maxOptions: 4,
      closeAfterMin: 30,
      maxFarmAccounts: 5,
    });
    expect(info.presets.length).toBeGreaterThan(0);
    expect(info.presets.every((p) => p.key !== null)).toBe(true);
    const cells = Object.fromEntries(info.permissions.map((p) => [p.action, p.cells]));
    expect(cells['Approve or reject requests']).toEqual({ R4: true, R5: true, admin: true });
    expect(cells['Give the Diplomat role']).toEqual({ R4: false, R5: true, admin: true });
    expect(cells['Manage state events']).toEqual({ R4: false, R5: false, admin: true });
    expect(cells['Add a gift code']).toEqual({ R4: true, R5: true, admin: true });
    expect(cells['Pause or resume the gift code queue']).toEqual({ R4: false, R5: false, admin: true });
    expect(cells['See Activity']).toEqual({ R4: 'Own alliance', R5: 'Own alliance', admin: 'All' });
    expect(info.permissions.map((p) => p.action)).toHaveLength(12);
  });
});
