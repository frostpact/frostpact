import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { EventRepo } from '../../../src/modules/events/eventRepo.ts';
import { EventService, fieldsOf } from '../../../src/modules/events/eventService.ts';
import type { EventUpdate } from '../../../src/modules/events/types.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { DAY, eventsEnv, FIRST, HOUR, NOW, plus } from '../helpers/eventsEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const admin = actorOf(0, null, 'admin', true);

/**
 * Runs `meanwhile` inside the first findOccurrence of `repo`, then lets that call go on: the other action lands in the
 * middle of the one being tested (a close making the next occurrence, an edit making it again). It waits for the other
 * action to end, at most `ms`: with a lock per event the other action waits for this one instead, and would never end
 * while this one is held here.
 */
function during(repo: EventRepo, meanwhile: () => Promise<unknown>, ms = 500): () => Promise<unknown> {
  const find = repo.findOccurrence.bind(repo);
  let other: Promise<unknown> = Promise.resolve();
  let fired = false;
  repo.findOccurrence = async (...args) => {
    if (!fired) {
      fired = true;
      other = meanwhile();
      await Promise.race([other.catch(() => undefined), new Promise((r) => setTimeout(r, ms))]);
    }
    return find(...args);
  };
  return () => other;
}

/** An ELM Bear Trap every 2 days from FIRST (Tue 2026-12-01 18:00), its first occurrence announced. */
async function announced() {
  const env = await eventsEnv(db);
  const event = await env.seed();
  await env.run(plus(FIRST, -24 * HOUR));
  const service = new EventService(env.bot.deps, env.bot.occurrences);
  /** The occurrences still to happen (scheduled or announced), by start. */
  const open = async () =>
    (await env.eventRepo.occurrences(event.id))
      .filter((o) => o.status === 'scheduled' || o.status === 'posted')
      .map((o) => o.startsAt.toISOString())
      .sort();
  return { env, event, service, open };
}

const moved = (startsAt: Date, intervalDays: number): EventUpdate['schedule'] => ({
  startsAt,
  recurrence: { kind: 'every_n_days', intervalDays },
});

/** No two actions on one event step on each other. */
describe('actions on one event at the same time', () => {
  it('an edit that moves the schedule while the closing makes the next occurrence leaves one next occurrence', async () => {
    const { env, event, service, open } = await announced();
    const closing = plus(FIRST, HOUR);
    const NEW = new Date('2026-12-04T10:00:00Z');
    const edit = during(env.bot.deps.repo, () =>
      service.update(admin, event.id, { ...fieldsOf(event), schedule: moved(NEW, 3) }, closing),
    );
    await env.run(closing);
    await edit();
    expect(await open()).toEqual([NEW.toISOString()]);
  });

  it('a pause while the closing makes the next occurrence: the paused event announces nothing more', async () => {
    const { env, event, service, open } = await announced();
    const channelId = await env.channel('events', env.elm.id);
    const pause = during(env.bot.deps.repo, () => service.pause(admin, event.id));
    await env.run(plus(FIRST, HOUR));
    await pause();
    // The day after: the time the next occurrence (2026-12-03) would be announced.
    await env.run(plus(FIRST, DAY + HOUR));
    expect(env.posts(channelId)).toHaveLength(1);
    expect(await open()).toEqual([]);
  });

  it('two edits at the same time leave the next occurrence of the last schedule only', async () => {
    const env = await eventsEnv(db);
    const event = await env.seed();
    const service = new EventService(env.bot.deps, env.bot.occurrences);
    const A = new Date('2026-12-05T10:00:00Z');
    const B = new Date('2026-12-06T12:00:00Z');
    const second = during(env.bot.deps.repo, () =>
      service.update(admin, event.id, { ...fieldsOf(event), schedule: moved(B, 4) }, NOW),
    );
    await service.update(admin, event.id, { ...fieldsOf(event), schedule: moved(A, 3) }, NOW);
    await second();
    const anchor = (await env.eventRepo.getEvent(event.id))?.anchorAt.toISOString();
    const open = (await env.eventRepo.occurrences(event.id))
      .filter((o) => o.status === 'scheduled' || o.status === 'posted')
      .map((o) => o.startsAt.toISOString());
    expect(open).toEqual([anchor]);
  });
});
