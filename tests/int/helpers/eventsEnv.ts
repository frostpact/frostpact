import type { Db } from '../../../src/core/db/client.ts';
import { playerAccounts, members } from '../../../src/core/db/schema.ts';
import type { Person } from '../../../src/core/identity/types.ts';
import { Notices } from '../../../src/core/notices.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import type { EventsDeps } from '../../../src/modules/events/deps.ts';
import { EventRepo } from '../../../src/modules/events/eventRepo.ts';
import { OccurrenceService, registerOccurrenceJobs } from '../../../src/modules/events/occurrenceService.ts';
import type { EventRow, NewEvent } from '../../../src/modules/events/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { structureEnv } from './structureEnv.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** Before the first occurrence. */
export const NOW = new Date('2026-11-30T10:00:00Z');
/** A Tuesday. */
export const FIRST = new Date('2026-12-01T18:00:00Z');
export const plus = (at: Date, ms: number) => new Date(at.getTime() + ms);

/** structureEnv with ELM (main) and ABC (academy), and the events services on a scheduler driven by the tests. */
export async function eventsEnv(db: Db) {
  const e = await structureEnv(db, {
    alliances: [
      { tag: 'ELM', kind: 'main' },
      { tag: 'ABC', kind: 'academy' },
    ],
  });
  const [elm, abc] = e.created;
  if (!elm || !abc) throw new Error('eventsEnv needs two alliances');
  const eventRepo = new EventRepo(db);
  const boot = () => {
    const scheduler = new Scheduler(db, e.logger);
    const deps: EventsDeps = {
      repo: new EventRepo(db),
      alliances: e.repo,
      setup: e.setup,
      gateway: () => e.gw,
      audit: e.audit,
      scheduler,
      logger: e.logger,
      notices: new Notices(),
      guildId: 'guild-1',
    };
    const occurrences = new OccurrenceService(deps);
    registerOccurrenceJobs(scheduler, occurrences);
    return { scheduler, deps, occurrences };
  };
  let bot = boot();
  const channel = async (key: string, allianceId: number | null) =>
    (await e.setup.channelId(key, allianceId)) ?? '';
  const role = async (key: string, allianceId: number | null) =>
    (await e.setup.roleId(key, allianceId)) ?? '';
  const setupMessages = new Set(e.gw.messages.keys());
  /** Messages in a channel posted after the setup (so without the panels), oldest first. */
  const posts = (channelId: string) =>
    [...e.gw.messages]
      .filter(([id, m]) => m.channelId === channelId && !setupMessages.has(id))
      .map(([id, m]) => ({ id, payload: m.payload }));
  return {
    ...e,
    eventRepo,
    elm,
    abc,
    channel,
    role,
    posts,
    /** An approved member of an alliance with a main account (a portal member when the person has no Discord). */
    async memberOf(
      person: Person,
      allianceId: number,
      nickname: string,
      approvedAt = plus(FIRST, -10 * DAY),
    ) {
      await db
        .insert(members)
        .values({ identityId: person.id, allianceId, status: 'approved', rank: 'R2', approvedAt });
      await db.insert(playerAccounts).values({
        fid: `fid-${person.id}`,
        identityId: person.id,
        kind: 'main',
        nickname,
        dataSource: 'manual',
      });
    },
    /** The services of the running bot; restart() replaces them. */
    get bot() {
      return bot;
    },
    /** A bot restart: a new scheduler and new services on the same database and server. */
    restart(): void {
      bot = boot();
    },
    /** Runs every job due at `at`, including the ones those jobs queue for the same time. */
    async run(at: Date): Promise<void> {
      for (let i = 0; i < 20; i++) if ((await bot.scheduler.tick(at)) === 0) return;
      throw new Error('jobs keep coming');
    },
    /** An ELM Bear Trap every 2 days straight in the database, with its first occurrence scheduled. */
    async seed(overrides: Partial<NewEvent> = {}, now = NOW): Promise<EventRow> {
      const input: NewEvent = {
        allianceId: elm.id,
        presetKey: 'bear-trap-1',
        name: 'Bear Trap 1',
        emoji: '🐻',
        recurrence: { kind: 'every_n_days', intervalDays: 2 },
        startsAt: FIRST,
        durationMinutes: 30,
        reminderOffsetsMin: [30, 10, 0],
        postAheadHours: 24,
        mentionRole: true,
        rsvpOptions: ['Yes', 'No', 'Maybe'],
        ...overrides,
      };
      const event = await eventRepo.insertEvent({
        ...input,
        channelId: await channel('events', input.allianceId),
        createdBy: testIdentity('seed'),
      });
      await bot.occurrences.schedule(event, input.startsAt, now);
      return event;
    },
  };
}
