import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { ERROR_KEYS } from '../../../src/core/errorKeys.ts';
import { portalLinkReply } from '../../../src/modules/portal/command.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const ANA = '300000000000000001';

describe('/portal', () => {
  it('gives an approved member a private link, audits it and keeps the code out of the audit', async () => {
    const e = await portalEnv(db);
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const text = await portalLinkReply(e.portalDeps, ANA, e.clock.now);
    const url = /<(https:\/\/portal\.test\/auth\/link\/([A-Za-z0-9_-]{43}))>/.exec(text);
    expect(url).not.toBeNull();
    const expires = Math.floor((e.clock.now.getTime() + 7 * 86_400_000) / 1000);
    expect(text).toContain(`<t:${expires}:R>`);
    const code = url![2]!;
    const rows = await db.select().from(auditLog);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'portal.link.created',
      target: `<@${ANA}>`,
      allianceId: e.elm.id,
    });
    expect(JSON.stringify(rows)).not.toContain(code);
    expect(e.posted.join('\n')).not.toContain(code);
    // The link opens a session.
    const res = await e.portalSend('POST', '/api/portal/link', { code });
    expect(res.status).toBe(200);
  });

  it('refuses a person waiting for the review', async () => {
    const e = await portalEnv(db);
    await e.request(ANA, e.elm.id, '411111112');
    await expect(portalLinkReply(e.portalDeps, ANA, e.clock.now)).rejects.toThrow(membersStrings.onlyMembers);
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });

  it('refuses a person who is not registered', async () => {
    const e = await portalEnv(db);
    await expect(portalLinkReply(e.portalDeps, '300000000000000050', e.clock.now)).rejects.toThrow(
      membersStrings.onlyMembers,
    );
  });

  it('says the portal is not open yet, with its key', async () => {
    const e = await portalEnv(db, { open: false });
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const err = await portalLinkReply(e.portalDeps, ANA, e.clock.now).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as UserFacingError).message).toBe("The portal isn't open yet.");
    expect((err as UserFacingError).detail?.key).toBe(ERROR_KEYS.portalClosed);
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });
});
