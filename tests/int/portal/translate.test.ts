import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ticketParticipants, tickets } from '../../../src/core/db/schema.ts';
import { TranslateRepo } from '../../../src/modules/translate/translateRepo.ts';
import { TranslateService } from '../../../src/modules/translate/translateService.ts';
import { loadTranslateConfig } from '../../../src/modules/translate/translateConfig.ts';
import { ticketOverwrites } from '../../../src/modules/tickets/access.ts';
import type { PortalTranslation } from '../../../src/modules/portal/api/types.ts';
import { FakeTranslator } from '../../fakes/fakeTranslator.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function setup(over: { limitPerHour?: number; budgetUsd?: number; on?: boolean } = {}) {
  const e = await chatEnv(db);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  const translator = new FakeTranslator();
  if (over.on !== false) {
    e.portalDeps.translate = new TranslateService({
      repo: new TranslateRepo(db),
      translator,
      gateway: () => e.gw,
      audit: e.audit,
      scheduler: e.scheduler,
      logger: e.logger,
      flags: loadTranslateConfig('config').flags,
      settings: async () => ({
        feature: 'translate',
        model: 'claude-haiku-5-5',
        effort: 'low',
        monthlyBudgetUsd: over.budgetUsd ?? 20,
        userLimitPerHour: over.limitPerHour ?? 30,
      }),
      ledger: e.ai.ledger,
      publicTtlMin: 10,
      clock: () => e.clock.now,
    });
  }
  const translate = async (rowId: number | string, body: unknown, c: string | null = cookie) => {
    const res = await e.portalSend('POST', `/api/portal/messages/${rowId}/translate`, body, c);
    return {
      status: res.status,
      body: (await res.json()) as { translation?: PortalTranslation; error?: { code: string } },
    };
  };
  const said = async (channel: string, content: string) => {
    const id = await e.discordSays(channel, PERSONAS.vik.id, content);
    const row = await e.bridge.repo.byDiscordId(id);
    if (!row) throw new Error('not saved');
    return row;
  };
  return { ...e, sasha, cookie, translator, translate, said };
}

describe('translate', () => {
  it('translates into the language of the profile, whatever the body says', async () => {
    const e = await setup();
    await e.portalDeps.prefs.setLanguage(e.sasha.id, 'ru', e.clock.now);
    const row = await e.said('elm-chat', 'hola amigos');
    const res = await e.translate(row.id, { language: 'en' });
    expect(res.status).toBe(200);
    expect(res.body.translation).toMatchObject({ kind: 'translated', text: '[Russian] hola amigos' });
    expect(e.translator.requests.map((r) => r.targetLanguage)).toEqual(['Russian']);
  });

  it('uses the language of the body without a preference, and the nine names', async () => {
    const e = await setup();
    const row = await e.said('elm-chat', 'hola');
    for (const [code, name] of [
      ['en', 'English'],
      ['ru', 'Russian'],
      ['tr', 'Turkish'],
      ['zh-CN', 'Simplified Chinese'],
      ['de', 'German'],
      ['fr', 'French'],
      ['es', 'Spanish'],
      ['pt-BR', 'Brazilian Portuguese'],
      ['it', 'Italian'],
    ] as const) {
      expect((await e.translate(row.id, { language: code })).status).toBe(200);
      expect(e.translator.requests.at(-1)?.targetLanguage).toBe(name);
    }
  });

  it('answers the second time from the cache, with no call', async () => {
    const e = await setup();
    const row = await e.said('elm-chat', 'hola');
    const first = await e.translate(row.id, { language: 'tr' });
    const second = await e.translate(row.id, { language: 'tr' });
    expect(second.body.translation).toEqual(first.body.translation);
    expect(first.body.translation).not.toHaveProperty('cached');
    expect(e.translator.requests).toHaveLength(1);
  });

  it('keeps the hourly limit of the person (the same one as Discord): limited', async () => {
    const e = await setup({ limitPerHour: 1 });
    const one = await e.said('elm-chat', 'uno');
    const two = await e.said('elm-chat', 'dos');
    expect((await e.translate(one.id, { language: 'en' })).body.translation?.kind).toBe('translated');
    expect((await e.translate(two.id, { language: 'en' })).body.translation).toEqual({ kind: 'limited' });
    expect(e.translator.requests).toHaveLength(1);
  });

  it('keeps the hourly limit with requests that arrive together', async () => {
    const e = await setup({ limitPerHour: 1 });
    const rows = [];
    for (let i = 0; i < 20; i++) rows.push(await e.said('elm-chat', `mensaje ${i}`));
    const results = await Promise.all(rows.map((r) => e.translate(r.id, { language: 'en' })));
    expect(e.translator.requests).toHaveLength(1);
    expect(results.filter((r) => r.body.translation?.kind === 'translated')).toHaveLength(1);
    expect(results.every((r) => [200, 429].includes(r.status))).toBe(true);
  });

  it('keeps the monthly budget: budget, with no call', async () => {
    const e = await setup({ budgetUsd: 0 });
    const row = await e.said('elm-chat', 'hola');
    expect((await e.translate(row.id, { language: 'en' })).body.translation).toEqual({ kind: 'budget' });
    expect(e.translator.requests).toHaveLength(0);
  });

  it('answers 403 for a message of a channel the person does not see, or one that is not sent', async () => {
    const e = await setup();
    const hidden = await e.said('elm-staff', 'secret');
    expect((await e.translate(hidden.id, { language: 'en' })).status).toBe(403);
    expect((await e.translate(999999, { language: 'en' })).status).toBe(403);
    const sending = await e.bridge.repo.insertFromPortal({
      channelId: e.idOf('elm-chat'),
      authorIdentityId: e.sasha.id,
      content: 'draft',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    expect((await e.translate(sending.id, { language: 'en' })).status).toBe(403);
    expect(e.translator.requests).toHaveLength(0);
  });

  it('refuses a language the portal does not have, and an unknown field', async () => {
    const e = await setup();
    const row = await e.said('elm-chat', 'hola');
    expect((await e.translate(row.id, { language: 'pl' })).status).toBe(400);
    expect((await e.translate(row.id, { language: 'en', extra: 1 })).status).toBe(400);
  });

  it('answers 404 not_found when the translate module is off', async () => {
    const e = await setup({ on: false });
    const row = await e.said('elm-chat', 'hola');
    const res = await e.translate(row.id, { language: 'en' });
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe('not_found');
  });

  it('sends the model names, not ids: members and roles by name, channels only when the person sees them', async () => {
    const e = await setup();
    const [roleId, role] =
      [...(await e.gw.permissionView()).roles].find(
        ([id, r]) => /^\d+$/.test(id) && r.name !== '@everyone',
      ) ?? [];
    const row = await e.said(
      'elm-chat',
      `<@${PERSONAS.dax.id}> <@&${roleId}> <#${e.idOf('elm-chat')}> <#${e.idOf('elm-staff')}> hola`,
    );
    await e.translate(row.id, { language: 'en' });
    const sent = e.translator.requests[0]?.text ?? '';
    expect(sent).toContain('@Dax');
    expect(sent).toContain(`@${role?.name}`);
    expect(sent).toContain('#elm-chat');
    expect(sent).not.toContain('elm-staff');
    expect(sent).not.toMatch(/\d{17,20}/);
  });

  it('names a ticket for its participant without Discord, who sees it through ticket_participants', async () => {
    const e = await setup();
    const channelId = await e.gw.createChannel({
      name: 'ticket-0001-support',
      type: 'text',
      parentId: (await e.setup.categoryId('tickets', null)) ?? '',
      overwrites: ticketOverwrites({
        everyoneRoleId: 'everyone',
        botUserId: 'bot',
        authorDiscordId: null,
        staffRoleIds: [await e.role('r4', e.elm.id)],
      }),
    });
    const [ticket] = await db
      .insert(tickets)
      .values({
        type: 'support',
        authorId: e.sasha.id,
        allianceId: e.elm.id,
        channelId,
        status: 'open',
        formData: { type: 'support', topic: 'Nickname', description: 'My name is wrong' },
        lastActivityAt: e.clock.now,
        createdAt: e.clock.now,
      })
      .returning();
    await db.insert(ticketParticipants).values({ ticketId: ticket?.id ?? 0, identityId: e.sasha.id });
    expect(await e.bridge.links.linkTicket(channelId)).toBe('linked');
    const row = await e.said('elm-chat', `look at <#${channelId}>`);
    await e.translate(row.id, { language: 'en' });
    expect(e.translator.requests[0]?.text).toContain('#ticket-0001-support');
  });
});
