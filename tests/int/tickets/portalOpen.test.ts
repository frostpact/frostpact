import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, ticketParticipants, tickets } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { ERROR_KEYS } from '../../../src/core/errorKeys.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { TicketParticipants } from '../../../src/modules/tickets/participants.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { NOW, supportInput, ticketsEnv } from '../helpers/ticketsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

async function setup() {
  const e = await ticketsEnv(db);
  const sasha = await e.portalMember('sasha', e.elm.id, 'Sasha');
  const actor = e.portalActor(sasha, e.elm.id);
  return { e, sasha, actor };
}

const rowsOf = (ticketId: number) =>
  db.select().from(ticketParticipants).where(eq(ticketParticipants.ticketId, ticketId));

describe('a ticket opened from the portal', () => {
  it('opens a support ticket for a member without Discord', async () => {
    const { e, sasha, actor } = await setup();
    const ticket = await e.tickets.open(actor, supportInput, NOW);
    expect(e.gw.channels.get(ticket.channelId)?.name).toBe('ticket-0001-support');
    expect(e.gw.channels.get(ticket.channelId)?.parentId).toBe(e.category);
    expect(e.viewers(ticket.channelId)).toEqual(
      [await e.role('r4', e.elm.id), await e.role('r5', e.elm.id), e.gw.botUserId].sort(),
    );
    const rows = await rowsOf(ticket.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ identityId: sasha.id, addedBy: null });
    const card = e.gw.messages.get(ticket.cardMessageId)?.payload;
    expect(card?.content).toContain('🎫 New **Member support** ticket from Sasha (portal).');
    expect(card?.allowedMentions?.users).toEqual([]);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'ticket.open'));
    expect(audit?.actorId).toBe(sasha.id);
    expect(e.told).toEqual([
      { kind: 'ticket.opened', ticketId: ticket.id, channelId: ticket.channelId, authorId: sasha.id },
    ]);
  });

  it('refuses an opening sooner than minIntervalMs with tickets.tooSoon and the time, before any channel', async () => {
    const { e, actor } = await setup();
    await e.tickets.open(actor, supportInput, NOW, { minIntervalMs: 600_000 });
    const olga = await e.portalMember('olga', e.elm.id, 'Olga');
    const create = vi.spyOn(e.gw, 'createChannel');
    const err = await e.tickets
      .open(
        actor,
        { type: 'report', reportedUserId: null, reportedIdentityId: olga.id, what: 'Spam' },
        new Date(NOW.getTime() + 60_000),
        { minIntervalMs: 600_000 },
      )
      .catch((x: unknown) => x);
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as UserFacingError).detail).toEqual({
      key: ERROR_KEYS.ticketTooSoon,
      params: { time: new Date(NOW.getTime() + 600_000).toISOString() },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('allows one open ticket per type', async () => {
    const { e, actor } = await setup();
    await e.tickets.open(actor, supportInput, NOW);
    const err = await e.tickets.open(actor, supportInput, NOW).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as UserFacingError).detail?.key).toBe(ERROR_KEYS.ticketAlreadyOpen);
  });

  it('reports a member without Discord by identity, with no uuid towards Discord', async () => {
    const { e, actor } = await setup();
    const olga = await e.portalMember('olga', e.elm.id, 'Olga');
    const ticket = await e.tickets.open(
      actor,
      { type: 'report', reportedUserId: null, reportedIdentityId: olga.id, what: 'Spam' },
      NOW,
    );
    expect(ticket.form).toMatchObject({ type: 'report', reportedUserId: '', reportedIdentityId: olga.id });
    const [row] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(row?.formData).toMatchObject({ reportedUserId: '', reportedIdentityId: olga.id });
    const card = e.gw.messages.get(ticket.cardMessageId)?.payload;
    const field = card?.embeds?.[0]?.toJSON().fields?.find((f) => f.name === 'Reported user');
    expect(field?.value).toBe('Olga (portal)');
    const shown = JSON.stringify(
      e.gw.messagesIn(ticket.channelId).map((m) => ({ ...m, embeds: m.embeds?.map((x) => x.toJSON()) })),
    );
    expect(shown).toContain('Olga (portal)');
    expect(shown).not.toMatch(UUID);
    expect(e.posted.join('\n')).not.toMatch(UUID);
  });

  it('keeps a report on a Moderator for the Admins only', async () => {
    const { e, actor } = await setup();
    await e.moderator('mod1');
    const ticket = await e.tickets.open(
      actor,
      { type: 'report', reportedUserId: 'mod1', what: 'Abuse' },
      NOW,
    );
    expect(ticket.form).toMatchObject({ type: 'report', reportedModerator: true });
    expect(e.viewers(ticket.channelId)).toEqual([e.gw.botUserId]);
    const card = e.gw.messages.get(ticket.cardMessageId)?.payload;
    expect(card?.allowedMentions?.roles).toEqual(['admin']);
  });

  it('treats the identity of a Moderator with Discord as the Moderator, for the Admins only', async () => {
    const { e, actor } = await setup();
    await e.moderator('mod1');
    const ticket = await e.tickets.open(
      actor,
      { type: 'report', reportedUserId: null, reportedIdentityId: testIdentity('mod1'), what: 'Abuse' },
      NOW,
    );
    expect(ticket.form).toMatchObject({ reportedUserId: 'mod1', reportedModerator: true });
    expect(ticket.form).not.toHaveProperty('reportedIdentityId');
    expect(e.viewers(ticket.channelId)).toEqual([e.gw.botUserId]);
    const card = e.gw.messages.get(ticket.cardMessageId)?.payload;
    expect(card?.allowedMentions?.roles).toEqual(['admin']);
  });

  it('reports a member with Discord given by identity as the snowflake, with nothing of the identity', async () => {
    const { e, actor } = await setup();
    await e.member('u7', e.elm.id, 'R2', '411111177');
    const ticket = await e.tickets.open(
      actor,
      { type: 'report', reportedUserId: null, reportedIdentityId: testIdentity('u7'), what: 'Spam' },
      NOW,
    );
    expect(ticket.form).toEqual({ type: 'report', reportedUserId: 'u7', what: 'Spam' });
  });

  it('refuses a malformed or unknown reported identity before any channel exists', async () => {
    const { e, actor } = await setup();
    const create = vi.spyOn(e.gw, 'createChannel');
    for (const bad of ['not-a-uuid' as IdentityId, testIdentity('nobody-here')]) {
      const err = await e.tickets
        .open(actor, { type: 'report', reportedUserId: null, reportedIdentityId: bad, what: 'x' }, NOW)
        .catch((x: unknown) => x);
      expect(err).toBeInstanceOf(UserFacingError);
      expect((err as UserFacingError).detail?.key).toBe(ERROR_KEYS.personGone);
    }
    expect(create).not.toHaveBeenCalled();
    expect(await db.select().from(tickets)).toHaveLength(0);
  });

  it('opens neither diplomacy nor application without Discord, nor their forms', async () => {
    const { e, actor } = await setup();
    const diplomacy = { type: 'diplomacy', allianceState: 'ABC 1', topic: 'NAP', message: 'Hi' } as const;
    await expect(e.tickets.open(actor, diplomacy, NOW)).rejects.toThrow(coreStrings.guildOnly);
    await expect(e.tickets.prepareOpen(actor, 'diplomacy')).rejects.toThrow(coreStrings.guildOnly);
    await expect(e.tickets.prepareOpen(actor, 'application')).rejects.toThrow(coreStrings.guildOnly);
    expect(await db.select().from(tickets)).toHaveLength(0);
  });

  it('opens only support and report from the portal', async () => {
    const { e, actor } = await setup();
    await expect(
      e.tickets.open(
        actor,
        { type: 'application', allianceId: e.elm.id, fid: '200000001', furnace: '', why: 'Hi' },
        NOW,
      ),
    ).rejects.toThrow(coreStrings.guildOnly);
  });

  it('leaves no ticket and no participant row when the channel cannot be created', async () => {
    const { e, actor } = await setup();
    e.gw.failOn = 'createChannel';
    await expect(e.tickets.open(actor, supportInput, NOW)).rejects.toThrow();
    expect(await db.select().from(tickets)).toHaveLength(0);
    expect(await db.select().from(ticketParticipants)).toHaveLength(0);
  });
});

describe('TicketParticipants', () => {
  it('adds once, lists the open tickets, clears one ticket and erases one person', async () => {
    const { e, sasha, actor } = await setup();
    const olga = await e.portalMember('olga', e.elm.id, 'Olga');
    const olgaActor = e.portalActor(olga, e.elm.id);
    const participants = new TicketParticipants(db);
    const mine = await e.tickets.open(actor, supportInput, NOW);
    const hers = await e.tickets.open(olgaActor, supportInput, NOW);
    expect(await participants.add(mine.id, sasha.id, null, NOW)).toBe(false);
    expect(await participants.add(mine.id, olga.id, sasha.id, NOW)).toBe(true);
    expect(await participants.openTicketIdsOf(sasha.id)).toEqual([mine.id]);
    expect((await participants.openTicketIdsOf(olga.id)).sort()).toEqual([mine.id, hers.id].sort());

    await e.ticketRepo.finishClose(hers.id, {
      closedBy: null,
      reason: 'done',
      closedAt: NOW,
      transcriptMessageId: null,
    });
    expect(await participants.openTicketIdsOf(olga.id)).toEqual([mine.id]);

    await participants.clear(mine.id);
    expect(await rowsOf(mine.id)).toHaveLength(0);
    expect(await rowsOf(hers.id)).toHaveLength(1);

    await participants.add(mine.id, sasha.id, null, NOW);
    await participants.eraseOf(sasha.id);
    expect(await rowsOf(mine.id)).toHaveLength(0);
    expect(await rowsOf(hers.id)).toHaveLength(1);
  });
});

describe('displayName', () => {
  it('names a server member, a portal member and someone without account', async () => {
    const { e, sasha } = await setup();
    await e.member('m1', e.elm.id, 'R2', '200000001', 'Marta');
    expect(await e.tickets.displayName(sasha.id)).toBe('Sasha');
    expect(await e.tickets.displayName(testIdentity('m1'))).toBe('Marta');
    const ghost = await portalPerson(db, 'ghost');
    expect(await e.tickets.displayName(ghost.id)).toBe('Someone');
  });
});
