import { isNull } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { jobs } from '../../../src/core/db/schema.ts';
import type { MessagePayloadLike } from '../../../src/core/gateway/types.ts';
import { EventService } from '../../../src/modules/events/eventService.ts';
import { RsvpService } from '../../../src/modules/events/rsvpService.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import { customIdsOf } from '../../fakes/payload.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { DAY, eventsEnv, FIRST, HOUR, MINUTE, plus } from '../helpers/eventsEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

type Env = Awaited<ReturnType<typeof eventsEnv>>;
const titleOf = (payload: MessagePayloadLike | undefined) => payload?.embeds?.[0]?.toJSON().title;
const occurrencesOf = async (env: Env, eventId: number) =>
  (await env.eventRepo.occurrences(eventId)).map((o) => [o.startsAt.toISOString(), o.status]);
const iso = (ms: number) => plus(FIRST, ms).toISOString();

describe('OccurrenceService', () => {
  it('runs an every-2-days event for three cycles, across a restart (criteria 8.4.1 and 8.4.2)', async () => {
    const env = await eventsEnv(db);
    const channelId = await env.channel('events', env.elm.id);
    const roleId = await env.role('member', env.elm.id);
    const event = await env.seed();
    for (let cycle = 0; cycle < 3; cycle++) {
      const start = plus(FIRST, cycle * 2 * DAY);
      await env.run(plus(start, -24 * HOUR));
      for (const offset of [30, 10, 0]) await env.run(plus(start, -offset * MINUTE));
      const open = env.posts(channelId);
      // The earlier announcements, this one and its three reminders.
      expect(open).toHaveLength(cycle + 4);
      expect(open.slice(-3).map((p) => p.payload.allowedMentions)).toEqual(
        Array(3).fill({ roles: [roleId] }),
      );
      const link = `https://discord.com/channels/guild-1/${channelId}/${open.at(-4)?.id}`;
      expect(open.at(-1)?.payload.content).toBe(
        `${s.reminderNow('🐻 Bear Trap 1')}\n${s.reminderLink(link)}\n<@&${roleId}>`,
      );
      if (cycle === 1) env.restart();
      await env.run(plus(start, 60 * MINUTE));
      const closed = env.posts(channelId);
      // The reminders are deleted, the announcements stay as Ended.
      expect(closed).toHaveLength(cycle + 1);
      expect(titleOf(closed[cycle]?.payload)).toBe(s.endedTitle('🐻 Bear Trap 1'));
      expect(customIdsOf(closed[cycle]?.payload)).toEqual([
        expect.stringMatching(/^events:attendance:v1:\d+$/),
      ]);
    }
    expect(await occurrencesOf(env, event.id)).toEqual([
      [iso(0), 'done'],
      [iso(2 * DAY), 'done'],
      [iso(4 * DAY), 'done'],
      [iso(6 * DAY), 'scheduled'],
    ]);
    const pending = await db.select().from(jobs).where(isNull(jobs.doneAt));
    expect(pending.map((j) => j.type).sort()).toEqual([
      'events.cleanup',
      'events.post_occurrence',
      'events.remind',
      'events.remind',
      'events.remind',
    ]);
  });

  it('mentions every active alliance for a state event, and nobody when the mention is off', async () => {
    const env = await eventsEnv(db);
    const common = await env.channel('events', null);
    await env.seed({
      allianceId: null,
      presetKey: 'svs',
      name: 'State vs State',
      emoji: '⚔️',
      reminderOffsetsMin: [10],
    });
    await env.run(plus(FIRST, -10 * MINUTE));
    const roles = [await env.role('member', env.elm.id), await env.role('member', env.abc.id)];
    expect(env.posts(common).at(-1)?.payload.allowedMentions).toEqual({ roles });
    await env.seed({
      name: 'Quiet',
      mentionRole: false,
      reminderOffsetsMin: [10],
      startsAt: plus(FIRST, HOUR),
    });
    await env.run(plus(FIRST, 50 * MINUTE));
    const last = env.posts(await env.channel('events', env.elm.id)).at(-1)?.payload;
    expect(last?.allowedMentions).toEqual({ roles: [] });
    expect(last?.content).not.toContain('<@&');
  });

  it('drops the reminders that are more than 10 minutes late, for example after an outage', async () => {
    const env = await eventsEnv(db);
    const channelId = await env.channel('events', env.elm.id);
    await env.seed();
    await env.run(plus(FIRST, -24 * HOUR));
    // The bot was down from 40 minutes before the start until 5 minutes after it.
    await env.run(plus(FIRST, 5 * MINUTE));
    const posts = env.posts(channelId);
    expect(posts).toHaveLength(2);
    expect(posts[1]?.payload.content).toContain(s.reminderNow('🐻 Bear Trap 1'));
  });

  it('pauses the event of an archived alliance instead of announcing it', async () => {
    const env = await eventsEnv(db);
    const event = await env.seed();
    await env.bot.deps.alliances.archive(env.elm.id);
    await env.run(plus(FIRST, -24 * HOUR));
    expect(env.posts(await env.channel('events', env.elm.id))).toEqual([]);
    expect((await env.eventRepo.getEvent(event.id))?.status).toBe('paused');
    expect(await occurrencesOf(env, event.id)).toEqual([[iso(0), 'skipped']]);
    expect(env.posted).toContain(s.pausedArchived('🐻 Bear Trap 1'));
  });

  it('skips the next occurrence: the announcement says Cancelled and its jobs do nothing', async () => {
    const env = await eventsEnv(db);
    const channelId = await env.channel('events', env.elm.id);
    const event = await env.seed();
    await env.run(plus(FIRST, -24 * HOUR));
    await env.run(plus(FIRST, -30 * MINUTE));
    const result = await env.bot.occurrences.skipNext(event, plus(FIRST, -20 * MINUTE));
    expect(result?.skipped).toEqual(FIRST);
    expect(result?.next?.startsAt).toEqual(plus(FIRST, 2 * DAY));
    const posts = env.posts(channelId);
    expect(posts).toHaveLength(1);
    expect(titleOf(posts[0]?.payload)).toBe(s.cancelledTitle('🐻 Bear Trap 1'));
    expect(customIdsOf(posts[0]?.payload)).toEqual([]);
    await env.run(plus(FIRST, 2 * HOUR));
    expect(env.posts(channelId)).toHaveLength(1);
    expect(await occurrencesOf(env, event.id)).toEqual([
      [iso(0), 'skipped'],
      [iso(2 * DAY), 'scheduled'],
    ]);
  });

  it('while an occurrence is in progress, skips the date after it and the series jumps over it', async () => {
    const env = await eventsEnv(db);
    const event = await env.seed();
    await env.run(plus(FIRST, -24 * HOUR));
    const result = await env.bot.occurrences.skipNext(event, plus(FIRST, 10 * MINUTE));
    expect(result?.skipped).toEqual(plus(FIRST, 2 * DAY));
    expect(result?.next?.startsAt).toEqual(plus(FIRST, 4 * DAY));
    await env.run(plus(FIRST, 60 * MINUTE));
    expect(await occurrencesOf(env, event.id)).toEqual([
      [iso(0), 'done'],
      [iso(2 * DAY), 'skipped'],
      [iso(4 * DAY), 'scheduled'],
    ]);
  });

  it('does not post twice when a job runs again', async () => {
    const env = await eventsEnv(db);
    const channelId = await env.channel('events', env.elm.id);
    const event = await env.seed();
    await env.run(plus(FIRST, -24 * HOUR));
    const [first] = await env.eventRepo.occurrences(event.id);
    await env.bot.occurrences.handlePost({ occurrenceId: first?.id });
    // For example a closing that is retried and schedules the same occurrence again.
    await env.bot.occurrences.schedule(event, FIRST, plus(FIRST, -23 * HOUR));
    await env.run(plus(FIRST, -23 * HOUR));
    expect(env.posts(channelId)).toHaveLength(1);
  });

  it('posts in the events channel of the template even after /setup apply recreated it', async () => {
    const env = await eventsEnv(db);
    const event = await env.seed();
    const old = await env.channel('events', env.elm.id);
    await env.gw.deleteChannel(old);
    await env.setup.apply();
    const fresh = await env.channel('events', env.elm.id);
    expect(fresh).not.toBe(old);
    await env.run(plus(FIRST, -24 * HOUR));
    expect(env.posts(fresh)).toHaveLength(1);
    expect((await env.eventRepo.getEvent(event.id))?.channelId).toBe(fresh);
  });

  it('deletes the announcement it just sent when the occurrence was skipped while it was being sent', async () => {
    const env = await eventsEnv(db);
    const channelId = await env.channel('events', env.elm.id);
    const event = await env.seed();
    const send = env.gw.sendMessage.bind(env.gw);
    env.gw.sendMessage = async (channel, payload) => {
      const id = await send(channel, payload);
      env.gw.sendMessage = send;
      await env.bot.occurrences.skipNext(event, plus(FIRST, -23 * HOUR));
      return id;
    };
    await env.run(plus(FIRST, -24 * HOUR));
    expect(env.posts(channelId)).toEqual([]);
  });

  it('deletes the reminder it just sent when the occurrence was closed while it was being sent', async () => {
    const env = await eventsEnv(db);
    const channelId = await env.channel('events', env.elm.id);
    const event = await env.seed({ reminderOffsetsMin: [10] });
    await env.run(plus(FIRST, -24 * HOUR));
    const send = env.gw.sendMessage.bind(env.gw);
    env.gw.sendMessage = async (channel, payload) => {
      const id = await send(channel, payload);
      env.gw.sendMessage = send;
      await env.bot.occurrences.skipNext(event, plus(FIRST, -11 * MINUTE));
      return id;
    };
    await env.run(plus(FIRST, -10 * MINUTE));
    const posts = env.posts(channelId);
    expect(posts).toHaveLength(1);
    expect(titleOf(posts[0]?.payload)).toBe(s.cancelledTitle('🐻 Bear Trap 1'));
  });

  it('keeps one occurrence per day for an event that lasts a whole day', async () => {
    const env = await eventsEnv(db);
    const channelId = await env.channel('events', env.elm.id);
    const event = await env.seed({
      recurrence: { kind: 'every_n_days', intervalDays: 1 },
      durationMinutes: 1440,
      reminderOffsetsMin: [],
    });
    for (let h = -24; h <= 5 * 24 + 1; h++) await env.run(plus(FIRST, h * HOUR));
    const days = (await env.eventRepo.occurrences(event.id)).slice(0, 5).map((o) => o.startsAt.toISOString());
    expect(days).toEqual([0, 1, 2, 3, 4].map((d) => iso(d * DAY)));
    expect(env.posts(channelId).length).toBeGreaterThanOrEqual(4);
    expect(new Set(env.posts(channelId).map((p) => p.id)).size).toBe(env.posts(channelId).length);
  });

  it('does not bring a cancelled announcement back when an answer is redrawn at the same time', async () => {
    const env = await eventsEnv(db);
    const rsvp = new RsvpService(env.bot.deps, env.bot.occurrences);
    const event = await env.seed();
    await env.run(plus(FIRST, -24 * HOUR));
    const [occurrence] = await env.eventRepo.occurrences(event.id);
    const messageId = occurrence?.messageId ?? '';
    const edit = env.gw.editMessage.bind(env.gw);
    let hooked = false;
    env.gw.editMessage = async (channel, id, payload) => {
      if (!hooked) {
        hooked = true;
        // The redraw of the answer is in flight: Skip next closes the occurrence now.
        await env.bot.occurrences.skipNext(event, plus(FIRST, -23 * HOUR));
      }
      return edit(channel, id, payload);
    };
    await rsvp.answer(testIdentity('u1'), occurrence?.id ?? 0, 0, plus(FIRST, -23 * HOUR));
    const message = env.gw.messages.get(messageId);
    expect(titleOf(message?.payload)).toBe(s.cancelledTitle('🐻 Bear Trap 1'));
    expect(customIdsOf(message?.payload)).toEqual([]);
  });

  it('draws a deleted event as Cancelled when an answer is redrawn at the same time', async () => {
    const env = await eventsEnv(db);
    const rsvp = new RsvpService(env.bot.deps, env.bot.occurrences);
    const events = new EventService(env.bot.deps, env.bot.occurrences);
    const event = await env.seed();
    await env.run(plus(FIRST, -24 * HOUR));
    const [occurrence] = await env.eventRepo.occurrences(event.id);
    const messageId = occurrence?.messageId ?? '';
    const edit = env.gw.editMessage.bind(env.gw);
    let hooked = false;
    env.gw.editMessage = async (channel, id, payload) => {
      if (!hooked) {
        hooked = true;
        await events.remove(actorOf(4, env.elm.id, 'r4-elm'), event.id);
      }
      return edit(channel, id, payload);
    };
    await rsvp.answer(testIdentity('u1'), occurrence?.id ?? 0, 0, plus(FIRST, -23 * HOUR));
    const message = env.gw.messages.get(messageId);
    expect(titleOf(message?.payload)).toBe(s.cancelledTitle('🐻 Bear Trap 1'));
    expect(customIdsOf(message?.payload)).toEqual([]);
  });

  it('draws a deleted event as Ended when a late answer after the end is redrawn at the same time', async () => {
    const env = await eventsEnv(db);
    const rsvp = new RsvpService(env.bot.deps, env.bot.occurrences);
    const events = new EventService(env.bot.deps, env.bot.occurrences);
    const event = await env.seed();
    await env.run(plus(FIRST, -24 * HOUR));
    const [occurrence] = await env.eventRepo.occurrences(event.id);
    const messageId = occurrence?.messageId ?? '';
    // Ended at FIRST + 30 min, still open until its closing at FIRST + 60 min: answers are taken.
    const late = plus(FIRST, 40 * MINUTE);
    const edit = env.gw.editMessage.bind(env.gw);
    let hooked = false;
    env.gw.editMessage = async (channel, id, payload) => {
      if (!hooked) {
        hooked = true;
        await events.remove(actorOf(4, env.elm.id, 'r4-elm'), event.id, late);
      }
      return edit(channel, id, payload);
    };
    await rsvp.answer(testIdentity('u1'), occurrence?.id ?? 0, 0, late);
    const message = env.gw.messages.get(messageId);
    expect(titleOf(message?.payload)).toBe(s.endedTitle('🐻 Bear Trap 1'));
    expect(customIdsOf(message?.payload)).toEqual([]);
  });

  it('tells the portal that an announcement went out, once its occurrence knows the message', async () => {
    const env = await eventsEnv(db);
    const channelId = await env.channel('events', env.elm.id);
    const event = await env.seed();
    const heard: unknown[] = [];
    env.bot.deps.notices.on('test', async (n) => {
      if (n.kind !== 'event.posted') return;
      const [row] = await env.eventRepo.occurrences(event.id);
      heard.push({ ...n, saved: row?.messageId ?? null });
    });
    await env.run(plus(FIRST, -24 * HOUR));
    const [announcement] = env.posts(channelId);
    const [occurrence] = await env.eventRepo.occurrences(event.id);
    expect(heard).toEqual([
      {
        kind: 'event.posted',
        occurrenceId: occurrence?.id,
        messageId: announcement?.id,
        saved: announcement?.id,
      },
    ]);
  });
});
