import { DrizzleQueryError, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tickets } from '../../../src/core/db/schema.ts';
import { TicketRepo } from '../../../src/modules/tickets/ticketRepo.ts';
import type { NewTicket } from '../../../src/modules/tickets/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const NOW = new Date('2026-12-01T10:00:00Z');
const support = (author = 'u1'): NewTicket => ({
  type: 'support',
  authorId: testIdentity(author),
  allianceId: null,
  form: { type: 'support', topic: 'Nick', description: 'Wrong name' },
  now: NOW,
});
const attachAs = (channelId: string) =>
  vi.fn(async (id: number) => ({ channelId, cardMessageId: `card-${id}` }));

describe('TicketRepo', () => {
  it('creates the ticket with its channel and card, and finds it by id, channel and author', async () => {
    const repo = new TicketRepo(db);
    const attach = attachAs('c1');
    const result = await repo.create(support(), attach);
    expect(attach).toHaveBeenCalledWith(1);
    expect(result).toEqual({
      kind: 'created',
      ticket: {
        id: 1,
        type: 'support',
        authorId: testIdentity('u1'),
        allianceId: null,
        channelId: 'c1',
        cardMessageId: 'card-1',
        status: 'open',
        claimedBy: null,
        form: { type: 'support', topic: 'Nick', description: 'Wrong name' },
        lastActivityAt: NOW,
        createdAt: NOW,
        closedBy: null,
        closedAt: null,
        closeReason: null,
        transcriptMessageId: null,
      },
    });
    expect((await repo.get(1))?.channelId).toBe('c1');
    expect((await repo.byChannel('c1'))?.id).toBe(1);
    expect((await repo.openOf(testIdentity('u1'), 'support'))?.id).toBe(1);
    expect(await repo.openOf(testIdentity('u1'), 'report')).toBeNull();
  });

  it('keeps one open ticket per type: a second one never gets to create a channel, even at the same time', async () => {
    const repo = new TicketRepo(db);
    const slow = vi.fn(async (id: number) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { channelId: `c${id}`, cardMessageId: `card-${id}` };
    });
    const results = await Promise.all([repo.create(support(), slow), repo.create(support(), slow)]);
    expect(results.map((r) => r.kind).sort()).toEqual(['created', 'duplicate']);
    expect(slow).toHaveBeenCalledTimes(1);
    expect((await repo.create(support('u2'), attachAs('c9'))).kind).toBe('created');
  });

  const report = (now = NOW): NewTicket => ({
    type: 'report',
    authorId: testIdentity('u1'),
    allianceId: null,
    form: { type: 'report', reportedUserId: 'u9', what: 'Spam' },
    now,
  });
  const WAIT = 10 * 60_000;

  it('refuses a ticket sooner than minIntervalMs after the last one of the author, of any type, without attach', async () => {
    const repo = new TicketRepo(db);
    await repo.create(support(), attachAs('c1'));
    const attach = attachAs('c2');
    const early = new Date(NOW.getTime() + WAIT - 60_000);
    expect(await repo.create({ ...report(early), minIntervalMs: WAIT }, attach)).toEqual({
      kind: 'tooSoon',
      retryAt: new Date(NOW.getTime() + WAIT),
    });
    expect(attach).not.toHaveBeenCalled();
    const onTime = new Date(NOW.getTime() + WAIT);
    expect((await repo.create({ ...report(onTime), minIntervalMs: WAIT }, attach)).kind).toBe('created');
    // Without minIntervalMs (Discord) nothing waits: another author, two types one minute apart.
    expect((await repo.create(support('u3'), attachAs('c3'))).kind).toBe('created');
    const u3 = { ...report(new Date(NOW.getTime() + 60_000)), authorId: testIdentity('u3') };
    expect((await repo.create(u3, attachAs('c4'))).kind).toBe('created');
  });

  it('lets one of two tickets of the same author at the same time through, with minIntervalMs', async () => {
    const repo = new TicketRepo(db);
    const slow = vi.fn(async (id: number) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { channelId: `c${id}`, cardMessageId: `card-${id}` };
    });
    const results = await Promise.all([
      repo.create({ ...support(), minIntervalMs: WAIT }, slow),
      repo.create({ ...report(), minIntervalMs: WAIT }, slow),
    ]);
    expect(results.map((r) => r.kind).sort()).toEqual(['created', 'tooSoon']);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('gives back any other unique violation as an error, not as a duplicate', async () => {
    const repo = new TicketRepo(db);
    await repo.create(support(), attachAs('c1'));
    // A channel id already saved breaks tickets_channel: not a second open ticket of the same type.
    const err = await repo.create(support('u2'), attachAs('c1')).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DrizzleQueryError);
    expect((err as DrizzleQueryError).cause).toMatchObject({ code: '23505', constraint: 'tickets_channel' });
    expect(await repo.openOf(testIdentity('u2'), 'support')).toBeNull();
  });

  it('leaves nothing behind when the channel cannot be created', async () => {
    const repo = new TicketRepo(db);
    await expect(
      repo.create(support(), async () => {
        throw new Error('discord down');
      }),
    ).rejects.toThrow('discord down');
    expect(await db.select().from(tickets)).toEqual([]);
    expect((await repo.create(support(), attachAs('c1'))).kind).toBe('created');
  });

  it('closes once: open → closing → closed, or back to open after a failure', async () => {
    const repo = new TicketRepo(db);
    await repo.create(support(), attachAs('c1'));
    expect((await repo.beginClose(1))?.status).toBe('closing');
    expect(await repo.beginClose(1)).toBeNull();
    expect(await repo.claim(1, testIdentity('r4'))).toBeNull();
    await repo.abortClose(1);
    expect((await repo.claim(1, testIdentity('r4')))?.claimedBy).toBe(testIdentity('r4'));
    await repo.beginClose(1);
    const closedAt = new Date('2026-12-02T10:00:00Z');
    expect(
      await repo.finishClose(1, {
        closedBy: testIdentity('r4'),
        reason: 'Solved',
        closedAt,
        transcriptMessageId: 'log-1',
      }),
    ).toBe(true);
    expect(await repo.get(1)).toMatchObject({
      status: 'closed',
      closedBy: testIdentity('r4'),
      closeReason: 'Solved',
      closedAt,
      transcriptMessageId: 'log-1',
    });
    expect(
      await repo.finishClose(1, {
        closedBy: testIdentity('r4'),
        reason: 'again',
        closedAt,
        transcriptMessageId: null,
      }),
    ).toBe(false);
    expect(await repo.openOf(testIdentity('u1'), 'support')).toBeNull();
  });

  it('closes a ticket with no closer when the bot does it, and keeps the time', async () => {
    const repo = new TicketRepo(db);
    await repo.create(support(), attachAs('c1'));
    const closedAt = new Date('2026-12-02T10:00:00Z');
    expect(
      await repo.finishClose(1, { closedBy: null, reason: 'gone', closedAt, transcriptMessageId: null }),
    ).toBe(true);
    expect(await repo.get(1)).toMatchObject({ status: 'closed', closedBy: null, closedAt });
  });

  it('reopens at startup the tickets a stop left closing', async () => {
    const repo = new TicketRepo(db);
    await repo.create(support(), attachAs('c1'));
    await repo.create(support('u2'), attachAs('c2'));
    await repo.beginClose(1);
    expect(await repo.reopenInterrupted()).toBe(1);
    expect((await repo.get(1))?.status).toBe('open');
  });

  it('lists the tickets not closed yet, closing ones included, the newest first', async () => {
    const repo = new TicketRepo(db);
    await repo.create(support(), attachAs('c1'));
    await repo.create(support('u2'), attachAs('c2'));
    await repo.create(support('u3'), attachAs('c3'));
    await repo.create(support('u4'), attachAs('c4'));
    await repo.beginClose(2);
    await repo.finishClose(3, {
      closedBy: null,
      reason: 'gone',
      closedAt: NOW,
      transcriptMessageId: null,
    });
    expect((await repo.notClosed()).map((t) => [t.id, t.status])).toEqual([
      [4, 'open'],
      [2, 'closing'],
      [1, 'open'],
    ]);
  });

  it('lists the tickets an author closed since a time, the last closed first, the time itself included', async () => {
    const repo = new TicketRepo(db);
    const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, '0')}T10:00:00Z`);
    const close = (id: number, day: number) =>
      repo.finishClose(id, {
        closedBy: null,
        reason: `r${id}`,
        closedAt: at(day),
        transcriptMessageId: null,
      });
    // u1 opens one at a time: four closed at different days, one still open; u2 has one closed too.
    for (const [id, day] of [
      [1, 2],
      [2, 5],
      [3, 3],
      [4, 1],
    ] as const) {
      await repo.create(support(), attachAs(`c${id}`));
      await close(id, day);
    }
    await repo.create(support(), attachAs('c5'));
    await repo.create(support('u2'), attachAs('c6'));
    await close(6, 4);
    expect((await repo.closedOf(testIdentity('u1'), at(2))).map((t) => [t.id, t.closeReason])).toEqual([
      [2, 'r2'],
      [3, 'r3'],
      [1, 'r1'],
    ]);
    expect(await repo.closedOf(testIdentity('u1'), at(6))).toEqual([]);
    expect((await repo.closedOf(testIdentity('u2'), at(1))).map((t) => t.id)).toEqual([6]);
  });

  it('saves the last activity and refuses form data that does not match the type', async () => {
    const repo = new TicketRepo(db);
    await repo.create(support(), attachAs('c1'));
    const later = new Date('2026-12-02T10:00:00Z');
    await repo.touch(1, later);
    expect((await repo.get(1))?.lastActivityAt).toEqual(later);
    await db
      .update(tickets)
      .set({ formData: { type: 'report', reportedUserId: 'u9', what: 'x' } })
      .where(eq(tickets.id, 1));
    await expect(repo.get(1)).rejects.toThrow(/form of type report/);
    await db
      .update(tickets)
      .set({ formData: { type: 'support' } })
      .where(eq(tickets.id, 1));
    await expect(repo.get(1)).rejects.toThrow();
  });
});
