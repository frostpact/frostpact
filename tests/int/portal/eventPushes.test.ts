import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { members as memberRows, portalPrefs } from '../../../src/core/db/schema.ts';
import type { NewEvent } from '../../../src/modules/events/types.ts';
import { RsvpService } from '../../../src/modules/events/rsvpService.ts';
import { createPortalApp } from '../../../src/modules/portal/app.ts';
import { startPortalListeners } from '../../../src/modules/portal/listeners.ts';
import type { PushService } from '../../../src/modules/portal/push/push.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FCM = 'https://fcm.googleapis.com/fcm/send/';

let current: { settle: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.settle();
  current = null;
});

type Env = Awaited<ReturnType<typeof setup>>;

/** Sasha (portal, ELM, R2), Dax (Discord, ELM, R4) and Nadia (portal, OAK, R2), each with a subscription. */
async function setup(pushes = true, over: Parameters<typeof portalEnv>[1] = {}) {
  const e = await portalEnv(db, over, { pushes });
  const sasha = (await portalPerson(db, 'sasha')).id;
  const nadia = (await portalPerson(db, 'nadia')).id;
  const dax = testIdentity(PERSONAS.dax.id);
  const approvedAt = new Date('2026-10-01T00:00:00Z');
  await db.insert(memberRows).values([
    { identityId: sasha, allianceId: e.elm.id, status: 'approved', rank: 'R2', approvedAt },
    { identityId: dax, allianceId: e.elm.id, status: 'approved', rank: 'R4', approvedAt },
    { identityId: nadia, allianceId: e.oak.id, status: 'approved', rank: 'R2', approvedAt },
  ]);
  if (pushes) {
    await e.subscribeFor(sasha, 'sasha');
    await e.subscribeFor(dax, 'dax');
    await e.subscribeFor(nadia, 'nadia');
  }
  const r = { ...e, sasha, dax, nadia };
  current = r;
  return r;
}

/** An event starting in two hours, announced; the clock goes to `offset` minutes before the start. */
async function announce(e: Env, over: Partial<NewEvent> = {}) {
  const startsAt = new Date(e.clock.now.getTime() + 2 * HOUR);
  const input: NewEvent = {
    allianceId: e.elm.id,
    presetKey: null,
    name: 'Bear Trap',
    emoji: '🐻',
    recurrence: { kind: 'once' },
    startsAt,
    durationMinutes: 30,
    reminderOffsetsMin: [10, 0],
    postAheadHours: 24,
    mentionRole: true,
    rsvpOptions: ['Yes', 'No', 'Maybe'],
    ...over,
  };
  const event = await e.eventRepo.insertEvent({
    ...input,
    channelId: (await e.setup.channelId('events', input.allianceId)) ?? '',
    createdBy: testIdentity('seed'),
  });
  const now = e.clock.now;
  await e.occurrences.schedule(event, startsAt, now);
  await e.run(now);
  const [occurrence] = await e.eventRepo.occurrences(event.id);
  if (!occurrence) throw new Error('no occurrence');
  return { event, occurrence, startsAt };
}

/** Moves the clock to `minutes` before the start, runs the due jobs and waits for the pushes. */
async function remindAt(e: Env, startsAt: Date, minutes: number) {
  e.clock.now = new Date(startsAt.getTime() - minutes * MINUTE);
  await e.run(e.clock.now);
  await e.settle();
}

const names = (e: Env) => e.pushSender.sent.map((s) => s.endpoint.replace(FCM, '')).sort();

describe('the reminders of the events as pushes', () => {
  it('push the people the role pings (not another alliance) after the message on Discord', async () => {
    const e = await setup();
    const { occurrence, startsAt } = await announce(e);
    await remindAt(e, startsAt, 10);
    expect(names(e)).toEqual(['dax', 'sasha']);
    for (const sent of e.pushSender.sent) {
      expect(sent.payload).toEqual({
        type: 'event',
        title: '🐻 Bear Trap starts in 10 minutes',
        body: 'Open the portal to answer.',
        url: `/portal/events?o=${occurrence.id}`,
      });
      expect(sent.opts).toEqual({ ttlSeconds: 600, urgency: 'high', topic: `occ-${occurrence.id}` });
    }
    const channelId = (await e.setup.channelId('events', e.elm.id)) ?? '';
    const last = [...e.gw.messages.values()].filter((m) => m.channelId === channelId).at(-1);
    expect(last?.payload.allowedMentions).toEqual({ roles: [await e.role('member', e.elm.id)] });
  });

  it('does not push who answered No, and pushes who answered Maybe', async () => {
    const e = await setup();
    const { occurrence, startsAt } = await announce(e);
    const rsvp = new RsvpService(e.eventsDeps, e.occurrences);
    expect(await rsvp.answer(e.sasha, occurrence.id, 1, e.clock.now)).toBe('No');
    await remindAt(e, startsAt, 10);
    expect(names(e)).toEqual(['dax']);
    e.pushSender.clear();
    expect(await rsvp.answer(e.sasha, occurrence.id, 2, e.clock.now)).toBe('Maybe');
    await remindAt(e, startsAt, 0);
    expect(names(e)).toEqual(['dax', 'sasha']);
  });

  it('with the mention off there is no push and no role on Discord', async () => {
    const e = await setup();
    const { startsAt } = await announce(e, { mentionRole: false });
    await remindAt(e, startsAt, 10);
    expect(e.pushSender.sent).toEqual([]);
    const channelId = (await e.setup.channelId('events', e.elm.id)) ?? '';
    const last = [...e.gw.messages.values()].filter((m) => m.channelId === channelId).at(-1);
    expect(last?.payload.content).toContain('Bear Trap');
    expect(last?.payload.content).not.toContain('<@&');
  });

  it('a state event reaches every alliance with a member role, and not one without', async () => {
    const e = await setup();
    const { startsAt } = await announce(e, { allianceId: null });
    await remindAt(e, startsAt, 10);
    expect(names(e)).toEqual(['dax', 'nadia', 'sasha']);
    e.pushSender.clear();
    const roleId = e.setup.roleId.bind(e.setup);
    vi.spyOn(e.setup, 'roleId').mockImplementation(async (key, allianceId) =>
      key === 'member' && allianceId === e.oak.id ? null : roleId(key, allianceId),
    );
    await remindAt(e, startsAt, 0);
    expect(names(e)).toEqual(['dax', 'sasha']);
  });

  it('keeps to the preference and the language of each person', async () => {
    const e = await setup();
    const { startsAt } = await announce(e);
    await db.insert(portalPrefs).values({ identityId: e.sasha, pushEvent: false });
    await remindAt(e, startsAt, 10);
    expect(names(e)).toEqual(['dax']);
    e.pushSender.clear();
    await db.insert(portalPrefs).values({ identityId: e.dax, language: 'ru' }).onConflictDoNothing();
    await remindAt(e, startsAt, 0);
    expect(e.pushSender.sent.map((s) => s.payload.title)).toEqual(['🐻 Bear Trap начинается сейчас']);
    e.pushSender.clear();
  });

  it('says "starts now" at the start with a 60 s time to live', async () => {
    const e = await setup();
    const { startsAt } = await announce(e);
    await remindAt(e, startsAt, 10);
    e.pushSender.clear();
    await remindAt(e, startsAt, 0);
    const now = e.pushSender.sent.filter((s) => s.payload.title === '🐻 Bear Trap starts now');
    expect(now.map((s) => s.endpoint.replace(FCM, '')).sort()).toEqual(['dax', 'sasha']);
    for (const sent of now) expect(sent.opts.ttlSeconds).toBe(60);
  });

  it('writes the minutes in the language of the profile', async () => {
    const e = await setup();
    const { startsAt } = await announce(e);
    await db.insert(portalPrefs).values({ identityId: e.sasha, language: 'ru' });
    await remindAt(e, startsAt, 10);
    const sasha = e.pushSender.sent.find((s) => s.endpoint === `${FCM}sasha`);
    expect(sasha?.payload.title).toBe('🐻 Bear Trap начнётся через 10 минут');
  });

  it('sends nothing when Discord fails, and once when the job runs again', async () => {
    const e = await setup();
    const { startsAt } = await announce(e);
    e.gw.failOn = 'sendMessage';
    await remindAt(e, startsAt, 10);
    expect(e.pushSender.sent).toEqual([]);
    // The retry runs 2 minutes late: the push says the 8 minutes that are left and expires at the start.
    await remindAt(e, startsAt, 8);
    expect(names(e)).toEqual(['dax', 'sasha']);
    for (const sent of e.pushSender.sent) {
      expect(sent.payload.title).toBe('🐻 Bear Trap starts in 8 minutes');
      expect(sent.opts.ttlSeconds).toBe(480);
    }
    await remindAt(e, startsAt, 7);
    expect(names(e)).toEqual(['dax', 'sasha']);
  });

  it('sends nothing for a reminder dropped because the occurrence was closed meanwhile', async () => {
    const e = await setup();
    const { startsAt } = await announce(e);
    vi.spyOn(e.eventRepo, 'addReminder').mockResolvedValue(false);
    await remindAt(e, startsAt, 10);
    expect(e.pushSender.sent).toEqual([]);
  });

  it('a failure of the pushes does not fail the reminder job on Discord', async () => {
    const e = await setup();
    const { startsAt } = await announce(e);
    vi.spyOn(e.portalDeps.push, 'toPeople').mockRejectedValue(new Error('boom'));
    await remindAt(e, startsAt, 10);
    const channelId = (await e.setup.channelId('events', e.elm.id)) ?? '';
    const reminders = [...e.gw.messages.values()].filter(
      (m) => m.channelId === channelId && m.payload.allowedMentions !== undefined,
    );
    expect(reminders.length).toBeGreaterThan(0);
    // The job is done: running again later sends nothing more on Discord.
    const before = e.gw.messages.size;
    await remindAt(e, startsAt, 8);
    expect(e.gw.messages.size).toBe(before);
  });

  it('with the pushes off the reminder goes out as before and the portal reads nothing', async () => {
    const later = vi.fn(() => {
      throw new Error('no push without keys');
    });
    const off = { enabled: false, later, idle: async () => {} } as unknown as PushService;
    const e = await setup(false, { push: off });
    const { startsAt } = await announce(e);
    await remindAt(e, startsAt, 10);
    expect(later).not.toHaveBeenCalled();
    const channelId = (await e.setup.channelId('events', e.elm.id)) ?? '';
    const last = [...e.gw.messages.values()].filter((m) => m.channelId === channelId).at(-1);
    expect(last?.payload.allowedMentions).toEqual({ roles: [await e.role('member', e.elm.id)] });
  });

  it('counts Unavailable as a No', async () => {
    const e = await setup();
    const { occurrence, startsAt } = await announce(e, { rsvpOptions: ['Yes', 'Unavailable'] });
    const rsvp = new RsvpService(e.eventsDeps, e.occurrences);
    await rsvp.answer(e.sasha, occurrence.id, 1, e.clock.now);
    await remindAt(e, startsAt, 10);
    expect(names(e)).toEqual(['dax']);
  });

  it('a job that runs after the start says "now"', async () => {
    const e = await setup();
    const { startsAt } = await announce(e);
    // Only the job of the start is still inside its grace, 5 minutes after the start.
    await remindAt(e, startsAt, -5);
    expect(names(e)).toEqual(['dax', 'sasha']);
    for (const sent of e.pushSender.sent) {
      expect(sent.payload.title).toBe('🐻 Bear Trap starts now');
      expect(sent.opts.ttlSeconds).toBe(60);
    }
  });

  it('sends one push per subscription and never two to the same person', async () => {
    const e = await setup();
    await e.subscribeFor(e.sasha, 'sasha-2');
    const { startsAt } = await announce(e);
    await remindAt(e, startsAt, 10);
    expect(names(e)).toEqual(['dax', 'sasha', 'sasha-2']);
    // The same person given twice (a role and a name of the same message) still gets one push per subscription.
    e.pushSender.clear();
    const render = () => ({ type: 'event' as const, title: 'T', body: 'B', url: '/portal/events' });
    await e.portalDeps.push.toPeople([e.sasha, e.dax, e.sasha], 'event', render, {
      ttlSeconds: 60,
      urgency: 'high',
    });
    expect(names(e)).toEqual(['dax', 'sasha', 'sasha-2']);
  });

  it('with the portal closed only an Admin gets the reminder', async () => {
    const e = await setup(true, { open: false });
    const root = testIdentity(PERSONAS.root.id);
    await db.insert(memberRows).values({
      identityId: root,
      allianceId: e.elm.id,
      status: 'approved',
      rank: 'R5',
      approvedAt: new Date('2026-10-01T00:00:00Z'),
    });
    await e.subscribeFor(root, 'root');
    const { startsAt } = await announce(e);
    await remindAt(e, startsAt, 10);
    expect(names(e)).toEqual(['root']);
  });

  it('createPortalApp can be called twice; the listeners only once at a time', async () => {
    const e = await setup();
    expect(() => createPortalApp(e.portalDeps)).not.toThrow();
    expect(() => createPortalApp(e.portalDeps)).not.toThrow();
    expect(() => startPortalListeners(e.portalDeps, e.services)).toThrow('Duplicate notice listener: portal');
    e.stopListeners();
    const stop = startPortalListeners(e.portalDeps, e.services);
    stop();
  });

  it('says "in 1 hour" for a reminder of 60 minutes', async () => {
    const e = await setup();
    const { startsAt } = await announce(e, { reminderOffsetsMin: [60] });
    await remindAt(e, startsAt, 60);
    expect(names(e)).toEqual(['dax', 'sasha']);
    for (const sent of e.pushSender.sent) expect(sent.payload.title).toBe('🐻 Bear Trap starts in 1 hour');
  });
});
