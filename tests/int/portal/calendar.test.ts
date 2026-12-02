import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog, calendarTokens, events as eventRows } from '../../../src/core/db/schema.ts';
import { createLogger } from '../../../src/core/logger.ts';
import { hashToken } from '../../../src/core/web/sessions.ts';
import { nextStart } from '../../../src/modules/events/recurrence.ts';
import type { NewEvent } from '../../../src/modules/events/types.ts';
import type { PortalCalendar, CalendarLink } from '../../../src/modules/portal/api/types.ts';
import { createPortalApp } from '../../../src/modules/portal/app.ts';
import { admission } from '../../../src/modules/portal/auth/portalAuth.ts';
import { icsDate } from '../../../src/modules/portal/calendar/ics.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { PORTAL_ORIGIN } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const logLines: string[] = [];

type Env = Awaited<ReturnType<typeof setup>>;

async function setup(over: Parameters<typeof chatEnv>[1] = {}, opts: Parameters<typeof chatEnv>[2] = {}) {
  logLines.length = 0;
  const logger = createLogger('debug', { write: (s: string) => void logLines.push(s) });
  const e = await chatEnv(db, { logger, ...over }, opts);
  await e.link('elm-events');
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const mirek = await portalPerson(db, 'mirek');
  await e.members.submitRequest(
    mirek.id,
    e.elm.id,
    lookedUp('411111122', { nickname: 'Mirek' }),
    e.clock.now,
  );
  const cookies = { sasha: await e.portalCookie(sasha.id), mirek: await e.portalCookie(mirek.id) };
  return { ...e, sasha, mirek, cookies };
}

async function seed(e: Env, over: Partial<NewEvent>, startsAt: Date) {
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
    mentionRole: false,
    rsvpOptions: ['Yes', 'No', 'Maybe'],
    ...over,
  };
  const event = await e.eventRepo.insertEvent({
    ...input,
    channelId: (await e.setup.channelId('events', input.allianceId)) ?? '',
    createdBy: testIdentity('seed'),
  });
  const occurrence = await e.occurrences.schedule(event, startsAt, e.clock.now);
  await e.run(e.clock.now);
  const [after] = (await e.eventRepo.occurrences(event.id)).filter((o) => o.id === occurrence.id);
  if (!after) throw new Error('no occurrence');
  return { event, occurrence: after };
}

async function world(e: Env) {
  const now = e.clock.now.getTime();
  // Tuesday 2026-11-24 18:00 UTC, then Tuesdays and Thursdays.
  const bear = await seed(e, { recurrence: { kind: 'weekly', weekdays: [2, 4] } }, new Date(now + 3 * HOUR));
  const svs = await seed(e, { name: 'SvS', emoji: '⚔️', allianceId: null }, new Date(now + 4 * DAY));
  const oakTrap = await seed(e, { name: 'Oakwood', allianceId: e.oak.id }, new Date(now + 3 * HOUR));
  const canyon = await e.eventRepo.insertEvent({
    allianceId: e.elm.id,
    presetKey: null,
    name: 'Canyon',
    emoji: '🏔️',
    recurrence: { kind: 'once' },
    startsAt: new Date(now + DAY),
    durationMinutes: 30,
    reminderOffsetsMin: [],
    postAheadHours: 24,
    mentionRole: false,
    rsvpOptions: ['Yes'],
    channelId: (await e.setup.channelId('events', e.elm.id)) ?? '',
    createdBy: testIdentity('seed'),
  });
  await db.update(eventRows).set({ status: 'paused' }).where(eq(eventRows.id, canyon.id));
  return { bear, svs, oakTrap };
}

const unfold = (text: string) => text.replace(/\r\n /g, '');
const reset = async (e: Env, cookie: string, language = 'en') => {
  const res = await e.portalSend('POST', '/api/portal/calendar/reset', { language }, cookie);
  return { status: res.status, body: (await res.json()) as CalendarLink };
};
const tokenOf = (url: string) => /\/cal\/([^/]+)\.ics$/.exec(url)?.[1] ?? '';
const fetchIcs = async (e: Env, token: string, headers: Record<string, string> = {}) => {
  const res = await e.portalGet(`/cal/${token}.ics`, null, headers);
  return { res, text: unfold(await res.text()) };
};
const vevents = (text: string) => text.split('BEGIN:VEVENT').slice(1);
/** The starts of Bear Trap a person sees: every date `nextStart` gives in the next 60 days. */
function bearDates(e: Env, w: Awaited<ReturnType<typeof world>>, skip: Date[] = []): Date[] {
  const out: Date[] = [];
  const until = e.clock.now.getTime() + 60 * DAY;
  let cursor = new Date(e.clock.now.getTime() - 1);
  for (;;) {
    const next = nextStart({ recurrence: w.bear.event.recurrence, anchorAt: w.bear.event.anchorAt }, cursor);
    if (!next || next.getTime() >= until) break;
    if (!skip.some((s) => s.getTime() === next.getTime())) out.push(next);
    cursor = next;
  }
  return out;
}
const bearBlocks = (text: string) => vevents(text).filter((v) => v.includes('SUMMARY:🐻 Bear Trap'));
const uidsOf = (text: string) => vevents(text).map((v) => /UID:(\S+)/.exec(v)?.[1]);

describe('the calendar address and the file of the calendar', () => {
  it('reports no calendar, makes one, and keeps only the hash', async () => {
    const e = await setup();
    const before = await e.portalGet('/api/portal/calendar', e.cookies.sasha);
    expect(await before.json()).toEqual({ active: false, createdAt: null });
    const made = await reset(e, e.cookies.sasha);
    expect(made.status).toBe(200);
    expect(made.body.url).toMatch(/^https:\/\/portal\.test\/cal\/[A-Za-z0-9_-]{43}\.ics$/);
    const token = tokenOf(made.body.url);
    const after = (await (
      await e.portalGet('/api/portal/calendar', e.cookies.sasha)
    ).json()) as PortalCalendar;
    expect(after).toEqual({ active: true, createdAt: e.clock.now.toISOString() });
    const [row] = await db.select().from(calendarTokens);
    expect(row?.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(token);
  });

  it('names the calendar after the installation (BRAND_NAME)', async () => {
    const e = await setup({}, { brand: 'Ice & Fire' });
    await world(e);
    const { body } = await reset(e, e.cookies.sasha);
    const { res, text } = await fetchIcs(e, tokenOf(body.url));
    expect(text).toContain('X-WR-CALNAME:Ice & Fire events · ELM');
    expect(text).toContain('PRODID:-//Ice & Fire//Portal//EN');
    expect(res.headers.get('Content-Disposition')).toBe('inline; filename="ice-fire.ics"');
  });

  it('serves the dates of the next 60 days with stable UIDs and the reminders', async () => {
    const e = await setup();
    const w = await world(e);
    const { body } = await reset(e, e.cookies.sasha);
    const { res, text } = await fetchIcs(e, tokenOf(body.url));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=300');
    expect(text).toContain('X-WR-CALNAME:Frostpact events · ELM');
    // The name of the installation: with the default name.
    expect(text).toContain('PRODID:-//Frostpact//Portal//EN');
    expect(res.headers.get('Content-Disposition')).toBe('inline; filename="frostpact.ics"');
    const dates = bearDates(e, w);
    expect(dates.length).toBeGreaterThan(15);
    const blocks = bearBlocks(text);
    expect(blocks).toHaveLength(dates.length);
    dates.forEach((d, i) => {
      const block = blocks[i] ?? '';
      expect(block).toContain(`UID:ev-${w.bear.event.id}-${icsDate(d)}@portal.test`);
      expect(block).toContain(`DTSTART:${icsDate(d)}`);
      expect(block).toContain('DURATION:PT30M');
      expect(block).toContain('TRIGGER:-PT10M');
      expect(block).toContain('TRIGGER:PT0S');
      expect(block).toContain('URL:https://portal.test/portal/events');
    });
    expect(text).toContain('SUMMARY:⚔️ SvS');
    expect(text).not.toContain('Oakwood');
    expect(text).not.toContain('Canyon');
  });

  it('leaves out the dates answered No, brings them back with a Maybe, and skips a cancelled one', async () => {
    const e = await setup();
    const w = await world(e);
    const { body } = await reset(e, e.cookies.sasha);
    const token = tokenOf(body.url);
    const all = bearDates(e, w);
    const no = await e.portalSend(
      'PUT',
      `/api/portal/occurrences/${w.bear.occurrence.id}/rsvp`,
      { option: 1 },
      e.cookies.sasha,
    );
    expect(no.status).toBe(200);
    const declined = await fetchIcs(e, token);
    expect(bearBlocks(declined.text)).toHaveLength(all.length - 1);
    expect(declined.text).not.toContain(`UID:ev-${w.bear.event.id}-${icsDate(w.bear.occurrence.startsAt)}@`);
    const maybe = await e.portalSend(
      'PUT',
      `/api/portal/occurrences/${w.bear.occurrence.id}/rsvp`,
      { option: 2 },
      e.cookies.sasha,
    );
    expect(maybe.status).toBe(200);
    expect(bearBlocks((await fetchIcs(e, token)).text)).toHaveLength(all.length);
    const skipped = await e.occurrences.skipNext(w.bear.event, e.clock.now);
    expect(skipped?.skipped).toEqual(w.bear.occurrence.startsAt);
    const after = await fetchIcs(e, token);
    expect(after.text).not.toContain(`UID:ev-${w.bear.event.id}-${icsDate(w.bear.occurrence.startsAt)}@`);
    expect(bearBlocks(after.text)).toHaveLength(all.length - 1);
    expect(after.text).toContain(`UID:ev-${w.bear.event.id}-${icsDate(all[1] as Date)}@`);
  });

  it('keeps the UID of a date when the bot makes its row', async () => {
    const e = await setup();
    const w = await world(e);
    const { body } = await reset(e, e.cookies.sasha);
    const token = tokenOf(body.url);
    const before = uidsOf((await fetchIcs(e, token)).text);
    const second = (bearDates(e, w) as Date[])[1] as Date;
    await e.occurrences.schedule(w.bear.event, second, e.clock.now);
    expect(uidsOf((await fetchIcs(e, token)).text)).toEqual(before);
  });

  it('writes the fixed parts in the language of the profile, or the one given at the reset', async () => {
    const e = await setup();
    await world(e);
    await e.portalDeps.prefs.setLanguage(e.sasha.id, 'ru', e.clock.now);
    const { body } = await reset(e, e.cookies.sasha, 'tr');
    const { text } = await fetchIcs(e, tokenOf(body.url));
    expect(text).toContain('X-WR-CALNAME:События Frostpact · ELM');
    expect(text).toContain('DESCRIPTION:🐻 Bear Trap начнётся через 10 минут');
    expect(text).toContain('DESCRIPTION:🐻 Bear Trap начинается сейчас');
    await db.execute(`delete from portal_prefs`);
    expect((await fetchIcs(e, tokenOf(body.url))).text).toContain(
      'X-WR-CALNAME:Frostpact etkinlikleri · ELM',
    );
  });

  it('answers 404 with one body for old, unknown and malformed tokens, and a reset kills the old one', async () => {
    const e = await setup();
    await world(e);
    const first = tokenOf((await reset(e, e.cookies.sasha)).body.url);
    const second = tokenOf((await reset(e, e.cookies.sasha)).body.url);
    expect(second).not.toBe(first);
    expect((await e.portalGet(`/cal/${first}.ics`)).status).toBe(404);
    expect((await e.portalGet(`/cal/${second}.ics`)).status).toBe(200);
    for (const path of [
      `/cal/${'A'.repeat(43)}.ics`,
      `/cal/${first}.ics`,
      '/cal/abc.ics',
      `/cal/${second}`,
    ]) {
      const res = await e.portalGet(path);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe('Not found');
    }
  });

  it('limits to 30 requests a minute per IP and answers HEAD without a body', async () => {
    const e = await setup();
    const token = tokenOf((await reset(e, e.cookies.sasha)).body.url);
    const ip = { 'CF-Connecting-IP': '203.0.113.7' };
    for (let i = 0; i < 30; i++) expect((await e.portalGet(`/cal/${token}.ics`, null, ip)).status).toBe(200);
    expect((await e.portalGet(`/cal/${token}.ics`, null, ip)).status).toBe(429);
    expect((await e.portalGet(`/cal/${token}.ics`, null, { 'CF-Connecting-IP': '203.0.113.8' })).status).toBe(
      200,
    );
    const head = await e.portal.request(`/cal/${token}.ics`, {
      method: 'HEAD',
      headers: { 'CF-Connecting-IP': '203.0.113.9' },
    });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('never writes the token in the log: the route is /cal/:file', async () => {
    const e = await setup();
    const token = tokenOf((await reset(e, e.cookies.sasha)).body.url);
    await e.portalGet(`/cal/${token}.ics`);
    const joined = logLines.join('');
    expect(joined).not.toContain(token);
    expect(joined).toContain('/cal/:file');
  });

  it('gives a person who is not approved a valid file with no events, and the calendar route answers 403', async () => {
    const e = await setup();
    await world(e);
    const service = e.services.calendar;
    const link = await service.reset(e.mirek.id, 'en', e.clock.now);
    const { res, text } = await fetchIcs(e, tokenOf(link.url));
    expect(res.status).toBe(200);
    expect(text).toContain('BEGIN:VCALENDAR');
    expect(text).toContain('X-WR-CALNAME:Frostpact events\r\n');
    expect(vevents(text)).toHaveLength(0);
    expect((await e.portalGet('/api/portal/calendar', e.cookies.mirek)).status).toBe(403);
    expect(
      (await e.portalSend('POST', '/api/portal/calendar/reset', { language: 'en' }, e.cookies.mirek)).status,
    ).toBe(403);
  });

  it('with the portal closed only an Admin has events, and it refills when it opens', async () => {
    const e = await setup();
    await world(e);
    const root = testIdentity(PERSONAS.root.id);
    await e.members.addApproved(
      root,
      e.elm.id,
      lookedUp('411111130', { nickname: 'Root' }),
      'R5',
      root,
      e.clock.now,
    );
    const sashaToken = tokenOf((await reset(e, e.cookies.sasha)).body.url);
    const rootToken = tokenOf((await e.services.calendar.reset(root, 'en', e.clock.now)).url);
    const closedDeps = {
      ...e.portalDeps,
      open: false,
      admitted: admission(false, { identities: e.identities, gateway: () => e.gw, actors: e.actors }),
    };
    const closed = createPortalApp(closedDeps).app;
    const sasha = await closed.request(`/cal/${sashaToken}.ics`);
    expect(sasha.status).toBe(200);
    const sashaText = unfold(await sasha.text());
    expect(sashaText).toContain('BEGIN:VCALENDAR');
    expect(vevents(sashaText)).toHaveLength(0);
    expect(
      vevents(unfold(await (await closed.request(`/cal/${rootToken}.ics`)).text())).length,
    ).toBeGreaterThan(0);
    const open = createPortalApp({ ...closedDeps, open: true, admitted: async () => true }).app;
    expect(
      vevents(unfold(await (await open.request(`/cal/${sashaToken}.ics`)).text())).length,
    ).toBeGreaterThan(0);
  });

  it('answers 503 while the portal is not ready', async () => {
    const e = await setup();
    const app = createPortalApp({ ...e.portalDeps, ready: () => false }).app;
    const res = await app.request('/cal/abc.ics');
    expect(res.status).toBe(503);
  });

  it('writes the reminders of an hour and of a day in hours and days', async () => {
    const e = await setup();
    await seed(e, { reminderOffsetsMin: [1440, 60, 45] }, new Date(e.clock.now.getTime() + 3 * DAY));
    const { body } = await reset(e, e.cookies.sasha);
    const { text } = await fetchIcs(e, tokenOf(body.url));
    expect(text).toContain('DESCRIPTION:🐻 Bear Trap starts in 1 day');
    expect(text).toContain('DESCRIPTION:🐻 Bear Trap starts in 1 hour');
    expect(text).toContain('DESCRIPTION:🐻 Bear Trap starts in 45 minutes');
    expect(text).not.toContain('1440 minutes');
  });

  it('without the events module the calendar route is 404 and the file stays valid and empty', async () => {
    const e = await setup();
    await world(e);
    const token = tokenOf((await reset(e, e.cookies.sasha)).body.url);
    const off = createPortalApp({ ...e.portalDeps, events: null }).app;
    const file = await off.request(`/cal/${token}.ics`);
    expect(file.status).toBe(200);
    const text = unfold(await file.text());
    expect(text).toContain('BEGIN:VCALENDAR');
    expect(text).toContain('X-WR-CALNAME:Frostpact events · ELM');
    expect(vevents(text)).toHaveLength(0);
    const cookie = e.cookies.sasha;
    expect((await off.request('/api/portal/calendar', { headers: { cookie } })).status).toBe(404);
    const resetOff = await off.request('/api/portal/calendar/reset', {
      method: 'POST',
      body: JSON.stringify({ language: 'en' }),
      headers: { cookie, 'Content-Type': 'application/json', 'X-Portal': '1', Origin: PORTAL_ORIGIN },
    });
    expect(resetOff.status).toBe(404);
  });
});
