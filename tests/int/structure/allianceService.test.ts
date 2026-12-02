import { PermissionFlagsBits as P } from 'discord.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { AllianceService } from '../../../src/modules/structure/allianceService.ts';
import { DonationsService, registerDonationsPanel } from '../../../src/modules/structure/donations.ts';
import { SEND } from '../../../src/modules/structure/overwrites.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf, moderatorOf, structureEnv } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const admin = actorOf(0, null, 'admin-user', true);

async function serviceEnv(alliances: { tag: string; kind: 'main' | 'sister' | 'academy' }[] = []) {
  const env = await structureEnv(db, { alliances });
  const service = new AllianceService({
    repo: env.repo,
    setup: env.setup,
    audit: env.audit,
    gateway: () => env.gw,
    managed: env.managed,
  });
  return { ...env, service };
}

describe('AllianceService', () => {
  it('adds an alliance, builds its roles and channels and logs it', async () => {
    const { service, gw, posted } = await serviceEnv();
    const { alliance, report } = await service.add(admin, {
      tag: 'ELM',
      name: 'Elmwood',
      kind: 'main',
      kid: 1234,
    });
    expect(report.error).toBeNull();
    expect(alliance.tag).toBe('ELM');
    expect([...gw.roles.values()].map((r) => r.name)).toEqual(
      expect.arrayContaining(['ELM', 'ELM R4', 'ELM R5']),
    );
    expect([...gw.channels.values()].map((c) => c.name)).toContain('🛡️ ELM');
    expect(await db.select().from(auditLog)).toHaveLength(1);
    expect(posted.at(-1)).toContain('alliance.add');
  });

  it('keeps the donations panel title on the current main alliance', async () => {
    const env = await structureEnv(db, { panelKinds: ['welcome', 'admin', 'staff'] });
    registerDonationsPanel(
      env.panels,
      new DonationsService({ db, audit: env.audit, setup: env.setup }),
      env.repo,
    );
    await env.setup.apply();
    const service = new AllianceService({
      repo: env.repo,
      setup: env.setup,
      audit: env.audit,
      gateway: () => env.gw,
      managed: env.managed,
    });
    const channelId = (await env.setup.channelId('donations', null)) ?? '';
    const title = () => env.gw.messagesIn(channelId)[0]?.embeds?.[0]?.data.title;
    expect(title()).toBe('Support the server');
    await service.add(admin, { tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 1234 });
    expect(title()).toBe('Support ELM');
    await service.archive(admin, 'ELM');
    expect(title()).toBe('Support the server');
    expect(env.gw.messagesIn(channelId)).toHaveLength(1);
  });

  it('only lets admins add alliances, and only one main alliance', async () => {
    const { service, setup, repo } = await serviceEnv([{ tag: 'ELM', kind: 'main' }]);
    for (const actor of [actorOf(5, 1), moderatorOf()]) {
      await expect(
        service.add(actor, { tag: 'ABC', name: 'x', kind: 'sister', kid: 1 }),
      ).rejects.toBeInstanceOf(UserFacingError);
    }
    await expect(service.archive(moderatorOf(), 'ELM')).rejects.toBeInstanceOf(UserFacingError);
    await expect(service.add(admin, { tag: 'NEW', name: 'x', kind: 'main', kid: 1 })).rejects.toThrow(
      /main alliance/,
    );
    // A refused add inside the setup run releases it.
    expect(setup.isApplying()).toBe(false);
    expect((await setup.apply()).report.error).toBeNull();
    expect((await repo.list()).map((a) => a.tag)).toEqual(['ELM']);
  });

  it('refuses to add an alliance while a setup run is in progress, without creating it', async () => {
    const { service, setup, repo } = await serviceEnv();
    const running = setup.apply();
    await expect(service.add(admin, { tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 1 })).rejects.toThrow(
      /already in progress/,
    );
    await running;
    expect(await repo.list()).toEqual([]);
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });

  it('refuses to archive an alliance while a setup run is in progress', async () => {
    const { service, setup, repo } = await serviceEnv([{ tag: 'ELM', kind: 'main' }]);
    const running = setup.apply();
    await expect(service.archive(admin, 'ELM')).rejects.toThrow(/already in progress/);
    await running;
    expect((await repo.findByTag('ELM'))?.status).toBe('active');
  });

  it('archives an alliance: read-only category for the other R5s, untouched by later plans', async () => {
    const { service, gw, managed, setup, repo, created } = await serviceEnv([
      { tag: 'ELM', kind: 'main' },
      { tag: 'ABC', kind: 'academy' },
    ]);
    const abc = created[1];
    if (!abc) throw new Error('fixture');
    await service.archive(admin, 'abc');
    expect((await repo.findById(abc.id))?.status).toBe('archived');

    const categoryId =
      (await managed.find({ kind: 'category', key: 'alliance', allianceId: abc.id }))?.discordId ?? '';
    const category = gw.channels.get(categoryId);
    expect(category?.name).toBe('🗄️ ABC');
    const elmR5 =
      (await managed.find({ kind: 'role', key: 'r5', allianceId: created[0]?.id ?? 0 }))?.discordId ?? '';
    const byId = new Map(category?.overwrites.map((o) => [o.id, o]));
    expect(byId.get('everyone')?.deny).toBe(P.ViewChannel);
    expect((byId.get(elmR5)?.allow ?? 0n) & P.ViewChannel).toBe(P.ViewChannel);
    expect((byId.get(elmR5)?.deny ?? 0n) & SEND).toBe(SEND);
    for (const channel of gw.channels.values()) {
      if (channel.parentId === categoryId) expect(channel.overwrites).toEqual(category?.overwrites);
    }
    const plan = await setup.plan();
    expect(plan.ops.filter((op) => op.ref.allianceId === abc.id)).toEqual([]);
  });

  it('leaves everything untouched when archiving fails midway', async () => {
    const { service, gw, managed, repo, created } = await serviceEnv([{ tag: 'ELM', kind: 'main' }]);
    await repo.create({ tag: 'NEW', name: 'No roles', kind: 'sister', kid: 1 });
    const elm = created[0];
    if (!elm) throw new Error('fixture');
    const categoryId =
      (await managed.find({ kind: 'category', key: 'alliance', allianceId: elm.id }))?.discordId ?? '';
    const before = gw.channels.get(categoryId)?.name;
    await expect(service.archive(admin, 'ELM')).rejects.toThrow();
    expect((await repo.findById(elm.id))?.status).toBe('active');
    expect(gw.channels.get(categoryId)?.name).toBe(before);
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });

  it('refuses to archive unknown or already archived alliances', async () => {
    const { service } = await serviceEnv([{ tag: 'ELM', kind: 'main' }]);
    await expect(service.archive(admin, 'NOPE')).rejects.toThrow(/No active alliance/);
    await service.archive(admin, 'ELM');
    await expect(service.archive(admin, 'ELM')).rejects.toThrow(/No active alliance/);
  });
});
