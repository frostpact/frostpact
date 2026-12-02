import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, portalSilences } from '../../../src/core/db/schema.ts';
import { silenceBody } from '../../../src/modules/portal/api/schemas.ts';
import type { PortalMe } from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const MINUTE = 60_000;

type Body = { until?: string | null; error?: { code: string; key?: string; params?: { time?: string } } };

async function setup() {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100 });
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const sashaCookie = await e.portalCookie(sasha.id);
  await e.approvedPersona('dax', 'R4', '411111121');
  const dax = await e.portalCookie(testIdentity(PERSONAS.dax.id));
  const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as Body });
  const silence = async (target: string, body: unknown, cookie: string = dax) =>
    json(await e.portalSend('PUT', `/api/portal/people/${target}/silence`, body, cookie));
  const write = async () => (await e.send(sashaCookie, 'elm-chat', { content: 'hi' })).status;
  return { ...e, sasha, sashaCookie, dax, silence, write };
}

describe('silence', () => {
  it('writes nothing when there is no silence to lift, and the previous one when there was', async () => {
    const e = await setup();
    expect(await e.silence(e.sasha.id, { minutes: null, reason: '' })).toEqual({
      status: 200,
      body: { until: null },
    });
    expect(await db.select().from(auditLog)).toHaveLength(0);
    expect(e.posted).toHaveLength(0);
    await e.silence(e.sasha.id, { minutes: 1440, reason: 'noise' });
    const until = new Date(e.clock.now.getTime() + 1440 * MINUTE).toISOString();
    await e.silence(e.sasha.id, { minutes: null, reason: '' });
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.silence.lifted'));
    expect(row?.details).toMatchObject({
      prevUntil: until,
      prevReason: 'noise',
      prevBy: `<@${PERSONAS.dax.id}>`,
    });
    // A silence that is already over is not lifted either.
    await e.silence(e.sasha.id, { minutes: 10, reason: 'old' });
    e.clock.now = new Date(e.clock.now.getTime() + 20 * MINUTE);
    await e.silence(e.sasha.id, { minutes: null, reason: '' });
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'portal.silence.lifted'))).toHaveLength(
      1,
    );
  });

  it('records the silence it replaces', async () => {
    const e = await setup();
    await e.silence(e.sasha.id, { minutes: 60, reason: 'first' });
    await e.silence(e.sasha.id, { minutes: 10, reason: 'second' });
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.silence'));
    expect(rows.at(-1)?.details).toMatchObject({ prevReason: 'first', reason: 'second' });
    expect(rows[0]?.details).not.toHaveProperty('prevReason');
  });

  it('two silences at the same time: the one that stays names the other as the one it replaced', async () => {
    const e = await setup();
    const [a, b] = await Promise.all([
      e.silence(e.sasha.id, { minutes: 60, reason: 'first' }),
      e.silence(e.sasha.id, { minutes: 10, reason: 'second' }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const [kept] = await db.select().from(portalSilences);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.silence'));
    const mine = rows.find((r) => (r.details as { reason?: string }).reason === kept?.reason);
    expect(mine?.details).toMatchObject({ prevReason: kept?.reason === 'first' ? 'second' : 'first' });
  });

  it('never sends the uuid of a member typed in the reason to #bot-log', async () => {
    const e = await setup();
    await e.silence(e.sasha.id, { minutes: 10, reason: `like <portal:${e.sasha.id}> said` });
    const line = e.posted.find((t) => t.includes('portal.silence'));
    expect(line).toBeDefined();
    expect(line).not.toContain(e.sasha.id);
    expect(line).toContain('Sasha (portal)');
  });

  it('lets a Moderator silence a member of any alliance, and a person with Discord stays a 422 even for themselves', async () => {
    const e = await setup();
    e.gw.addMember('300000000000000009', { roleIds: [await e.role('moderator', null)] });
    const mod = testIdentity('300000000000000009');
    await e.members.addApproved(
      mod,
      e.oak.id,
      lookedUp('411111126', { nickname: 'Modo' }),
      'R1',
      mod,
      e.clock.now,
    );
    const modCookie = await e.portalCookie(mod);
    expect((await e.silence(e.sasha.id, { minutes: 10, reason: 'x' }, modCookie)).status).toBe(200);
    // The Admin has Discord: silencing oneself is a 422 (canSilence would allow it; the Discord check refuses).
    const root = testIdentity(PERSONAS.root.id);
    await e.members.addApproved(
      root,
      e.elm.id,
      lookedUp('411111124', { nickname: 'Root' }),
      'R1',
      root,
      e.clock.now,
    );
    const rootCookie = await e.portalCookie(root);
    const self = await e.silence(root, { minutes: 10, reason: 'x' }, rootCookie);
    expect(self.status).toBe(422);
    expect(self.body.error?.key).toBe('silence.hasDiscord');
  });

  it('ignores the silence of a person who linked Discord after it, and lets a moderator lift it', async () => {
    const e = await setup();
    const root = testIdentity(PERSONAS.root.id);
    await e.members.addApproved(
      root,
      e.elm.id,
      lookedUp('411111124', { nickname: 'Root' }),
      'R1',
      root,
      e.clock.now,
    );
    const rootCookie = await e.portalCookie(root);
    await db.insert(portalSilences).values({
      identityId: root,
      until: new Date(e.clock.now.getTime() + 60 * MINUTE),
      by: testIdentity(PERSONAS.dax.id),
      reason: 'old',
      createdAt: e.clock.now,
    });
    // On Discord the timeout rules: the old silence of the portal neither blocks nor shows.
    expect((await e.send(rootCookie, 'elm-chat', { content: 'hi' })).status).toBe(201);
    await e.bridge.outbox.idle();
    const me = await e.portalGet('/api/portal/me', rootCookie);
    expect(((await me.json()) as PortalMe).silencedUntil).toBeNull();
    // Setting one is still refused, lifting is allowed.
    expect((await e.silence(root, { minutes: 10, reason: 'x' })).status).toBe(422);
    expect(await e.silence(root, { minutes: null, reason: '' })).toEqual({
      status: 200,
      body: { until: null },
    });
    expect(await db.select().from(portalSilences).where(eq(portalSilences.identityId, root))).toHaveLength(0);
  });

  it('silences for an hour: the send route answers 403 silenced, the `me` route shows the end, 61 minutes later it writes again', async () => {
    const e = await setup();
    const res = await e.silence(e.sasha.id, { minutes: 60, reason: 'spam' });
    const until = new Date(e.clock.now.getTime() + 60 * MINUTE).toISOString();
    expect(res).toEqual({ status: 200, body: { until } });
    const blocked = await e.send(e.sashaCookie, 'elm-chat', { content: 'hi' });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as Body).error).toMatchObject({
      code: 'silenced',
      params: { time: until },
    });
    const me = await e.portalGet('/api/portal/me', e.sashaCookie);
    expect(((await me.json()) as PortalMe).silencedUntil).toBe(until);
    e.clock.now = new Date(e.clock.now.getTime() + 61 * MINUTE);
    expect(await e.write()).toBe(201);
    await e.bridge.outbox.idle();
  });

  it('audits portal.silence with minutes, until and reason; #bot-log shows the nickname, never the uuid', async () => {
    const e = await setup();
    await e.silence(e.sasha.id, { minutes: 60, reason: 'spam' });
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.silence'));
    expect(row).toMatchObject({
      target: `<portal:${e.sasha.id}>`,
      allianceId: e.elm.id,
      details: {
        minutes: 60,
        until: new Date(e.clock.now.getTime() + 60 * MINUTE).toISOString(),
        reason: 'spam',
      },
    });
    const line = e.posted.find((t) => t.includes('portal.silence'));
    expect(line).toContain('Sasha');
    expect(line).not.toContain(e.sasha.id);
  });

  it('keeps the reason as typed in the audit: #bot-log gets it as text, the sink allows no mentions', async () => {
    const e = await setup();
    const reason = '@everyone <@&123456789012345678> stop';
    await e.silence(e.sasha.id, { minutes: 10, reason });
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.silence'));
    expect(row?.details).toMatchObject({ reason });
    // The ping is stopped at the sink (src/app.ts sends #bot-log with allowedMentions: { parse: [] }); the text is data.
    expect(e.posted.find((t) => t.includes('portal.silence'))).toContain('@everyone');
  });

  it('refuses who cannot act: a R2 on an R2, an R4 of another alliance; accepts the Admin', async () => {
    const e = await setup();
    const mirek = await e.approved('mirek', 'R2', '411111122');
    const mirekCookie = await e.portalCookie(mirek.id);
    expect((await e.silence(e.sasha.id, { minutes: 10, reason: 'x' }, mirekCookie)).status).toBe(403);
    expect((await e.silence(mirek.id, { minutes: 10, reason: 'x' }, e.sashaCookie)).status).toBe(403);
    const mira = testIdentity(PERSONAS.mira.id);
    await e.members.addApproved(
      mira,
      e.oak.id,
      lookedUp('411111123', { nickname: 'Mira' }),
      'R4',
      mira,
      e.clock.now,
    );
    const miraCookie = await e.portalCookie(mira);
    expect((await e.silence(e.sasha.id, { minutes: 10, reason: 'x' }, miraCookie)).status).toBe(403);
    const root = testIdentity(PERSONAS.root.id);
    await e.members.addApproved(
      root,
      e.elm.id,
      lookedUp('411111124', { nickname: 'Root' }),
      'R1',
      mira,
      e.clock.now,
    );
    const rootCookie = await e.portalCookie(root);
    expect((await e.silence(e.sasha.id, { minutes: 10, reason: 'x' }, rootCookie)).status).toBe(200);
    expect(await e.write()).toBe(403);
  });

  it('answers 422 silence.hasDiscord for a member with Discord, and 404 for who is not a member', async () => {
    const e = await setup();
    const vik = await e.approvedPersona('vik', 'R2', '411111125');
    const has = await e.silence(vik, { minutes: 10, reason: 'x' });
    expect(has.status).toBe(422);
    expect(has.body.error).toMatchObject({ key: 'silence.hasDiscord' });
    const stranger = await portalPerson(db, 'stranger');
    expect((await e.silence(stranger.id, { minutes: 10, reason: 'x' })).status).toBe(404);
    expect((await e.silence('not-a-uuid', { minutes: 10, reason: 'x' })).status).toBe(400);
  });

  it('answers 400 invalid for 30 minutes, an empty reason with a duration, an unknown field and a long reason', async () => {
    const e = await setup();
    for (const body of [
      { minutes: 30, reason: 'x' },
      { minutes: 60, reason: '   ' },
      { minutes: 60, reason: 'x', extra: 1 },
      { minutes: 60, reason: 'x'.repeat(201) },
    ]) {
      const res = await e.silence(e.sasha.id, body);
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('invalid');
    }
    expect(await db.select().from(portalSilences)).toHaveLength(0);
    expect(silenceBody.safeParse({ minutes: 10080, reason: 'x'.repeat(200) }).success).toBe(true);
  });

  it('lifts with minutes null: the row goes, portal.silence.lifted is audited, the send route works again', async () => {
    const e = await setup();
    await e.silence(e.sasha.id, { minutes: 1440, reason: 'noise' });
    expect(await e.write()).toBe(403);
    const lifted = await e.silence(e.sasha.id, { minutes: null, reason: '' });
    expect(lifted).toEqual({ status: 200, body: { until: null } });
    expect(await db.select().from(portalSilences)).toHaveLength(0);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.silence.lifted'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: `<portal:${e.sasha.id}>`, allianceId: e.elm.id });
    expect(await e.write()).toBe(201);
    await e.bridge.outbox.idle();
  });

  it('replaces an earlier silence', async () => {
    const e = await setup();
    await e.silence(e.sasha.id, { minutes: 10080, reason: 'a' });
    await e.silence(e.sasha.id, { minutes: 10, reason: 'b' });
    const rows = await db.select().from(portalSilences);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: 'b', until: new Date(e.clock.now.getTime() + 10 * MINUTE) });
  });

  it('does not block the preferences route or the channel state route for the silenced person', async () => {
    const e = await setup();
    await e.silence(e.sasha.id, { minutes: 60, reason: 'x' });
    const lang = await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'ru' }, e.sashaCookie);
    expect(lang.status).toBe(204);
    const mute = await e.portalSend(
      'PUT',
      `/api/portal/channels/${e.idOf('elm-chat')}/mute`,
      { muted: true },
      e.sashaCookie,
    );
    expect(mute.status).toBe(204);
    expect(
      (await e.portalGet(`/api/portal/channels/${e.idOf('elm-chat')}/messages`, e.sashaCookie)).status,
    ).toBe(200);
  });
});
