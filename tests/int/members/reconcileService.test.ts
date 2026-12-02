import { GatewayRateLimitError } from 'discord.js';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiscordGuildGateway } from '../../../src/core/gateway/discord.ts';
import type { GuildGateway } from '../../../src/core/gateway/types.ts';
import { RECONCILE_SKIP_MS, ReconcileService } from '../../../src/modules/members/reconcileService.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { rateLimitedGuild } from '../../fakes/fakeMembersGuild.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const sorted = (ids: Iterable<string> | undefined) => [...(ids ?? [])].sort();

async function env() {
  const e = await membersEnv(db);
  return { ...e, reconcile: new ReconcileService(e.deps) };
}

describe('ReconcileService', () => {
  it('never acts on the cache of discord.js: a refused read of the members fails the job and marks nobody left', async () => {
    const e = await env();
    await e.approved('u1', e.elm.id, 'R2', '100000001');
    // Discord refuses the full read (gateway opcode 8 rate limited) while the cache of discord.js has a full count of
    // members, none of them u1: the panel may show those names, the role check must not take them as the server.
    const discord = new DiscordGuildGateway(rateLimitedGuild(3, 3).guild);
    const gw = new Proxy(e.gw, {
      get: (target, key) =>
        key === 'listMembers'
          ? (...args: Parameters<GuildGateway['listMembers']>) => discord.listMembers(...args)
          : Reflect.get(target, key),
    });
    const reconcile = new ReconcileService({ ...e.deps, gateway: () => gw });
    await expect(reconcile.runJob(new Date('2026-11-17T10:00:00Z'))).rejects.toBeInstanceOf(
      GatewayRateLimitError,
    );
    expect((await e.members.get(testIdentity('u1')))?.status).toBe('approved');
  });

  it('marks nobody as left, and says so, when Discord returns no members', async () => {
    const { reconcile, approved, gw, members, posted, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    gw.members.clear();
    expect(await reconcile.reconcile()).toEqual({ fixed: 0, left: 0, failed: 0 });
    expect((await members.get(testIdentity('u1')))?.status).toBe('approved');
    expect(posted.at(-1)).toBe(s.reconcileSkippedEmpty);
  });

  it('runs the job once when the startup run and the 6-hour run come in the same tick', async () => {
    const { reconcile, approved, gw, elm } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    let lists = 0;
    const list = gw.listMembers.bind(gw);
    gw.listMembers = async () => {
      lists++;
      return list();
    };
    const now = new Date('2026-11-17T10:00:00Z');
    expect(await reconcile.runJob(now)).toEqual({ fixed: 0, left: 0, failed: 0 });
    expect(await reconcile.runJob(now)).toBeNull();
    expect(await reconcile.runJob(new Date(now.getTime() + RECONCILE_SKIP_MS))).not.toBeNull();
    expect(lists).toBe(2);
  });

  it('restores a managed role removed by hand and logs it in #bot-log', async () => {
    const { reconcile, approved, gw, role, posted, elm } = await env();
    await approved('u1', elm.id, 'R4', '100000001');
    const r4 = await role('r4', elm.id);
    gw.members.get('u1')?.roleIds.delete(r4);
    expect(await reconcile.reconcile()).toEqual({ fixed: 1, left: 0, failed: 0 });
    expect(gw.members.get('u1')?.roleIds.has(r4)).toBe(true);
    expect(posted.at(-1)).toBe(s.reconcileReport([s.reconcileLine('<@u1>', [r4], [])]));
  });

  it('takes alliance roles from users who are not approved members, and leaves other roles alone', async () => {
    const { reconcile, approved, members, gw, role, elm } = await env();
    const member = await role('member', elm.id);
    const guest = await role('guest', null);
    gw.addMember('intruder', { roleIds: [member, guest, 'unmanaged'] });
    await approved('u1', elm.id, 'R2', '100000001');
    await members.submitRequest(testIdentity('p1'), elm.id, lookedUp('100000009'), new Date());
    gw.addMember('p1', { roleIds: [member] });
    expect(await reconcile.reconcile()).toEqual({ fixed: 2, left: 0, failed: 0 });
    expect(sorted(gw.members.get('intruder')?.roleIds)).toEqual(sorted([guest, 'unmanaged']));
    expect(sorted(gw.members.get('p1')?.roleIds)).toEqual([]);
    expect(sorted(gw.members.get('u1')?.roleIds)).toEqual([member]);
  });

  it('never gives or takes the Moderator role, which the Admins assign by hand', async () => {
    const { reconcile, approved, gw, role, elm } = await env();
    const moderator = await role('moderator', null);
    expect(moderator).toBeTruthy();
    await approved('u1', elm.id, 'R2', '100000001');
    gw.members.get('u1')?.roleIds.add(moderator);
    gw.addMember('mod1', { roleIds: [moderator] });
    expect(await reconcile.reconcile()).toEqual({ fixed: 0, left: 0, failed: 0 });
    expect(gw.members.get('u1')?.roleIds.has(moderator)).toBe(true);
    expect(sorted(gw.members.get('mod1')?.roleIds)).toEqual([moderator]);
  });

  it('marks as left the members gone from the server and those of archived alliances', async () => {
    const { reconcile, approved, members, gw, repo, posted, elm, abc } = await env();
    await approved('u1', elm.id, 'R2', '100000001');
    await approved('u2', abc.id, 'R3', '100000002');
    gw.members.delete('u1');
    await repo.archive(abc.id);
    expect(await reconcile.reconcile()).toEqual({ fixed: 1, left: 2, failed: 0 });
    expect((await members.get(testIdentity('u1')))?.status).toBe('left');
    expect((await members.get(testIdentity('u2')))?.status).toBe('left');
    expect(sorted(gw.members.get('u2')?.roleIds)).toEqual([]);
    const report = posted.at(-1) ?? '';
    expect(report).toContain(s.reconcileLeft('<@u1>'));
    expect(report).toContain(s.reconcileLeft('<@u2>'));
  });

  it('stays quiet when roles match, skips bots and reports failures', async () => {
    const { reconcile, approved, gw, role, posted, elm } = await env();
    await approved('u1', elm.id, 'R5', '100000001');
    const member = await role('member', elm.id);
    gw.addMember('some-bot', { bot: true, roleIds: [member] });
    const count = posted.length;
    expect(await reconcile.reconcile()).toEqual({ fixed: 0, left: 0, failed: 0 });
    expect(posted).toHaveLength(count);
    expect(gw.members.get('some-bot')?.roleIds.has(member)).toBe(true);
    gw.members.get('u1')?.roleIds.delete(await role('r5', elm.id));
    gw.failOn = 'addRoles';
    expect(await reconcile.reconcile()).toEqual({ fixed: 0, left: 0, failed: 1 });
    expect(posted.at(-1)).toBe(s.reconcileReport([s.reconcileFailed('<@u1>')]));
  });

  it('writes how many members it read and how many the cache of the bot holds', async () => {
    const e = await env();
    await e.approved('u1', e.elm.id, 'R2', '100000001');
    const info = vi.spyOn(e.logger, 'info');
    await e.reconcile.reconcile();
    const n = e.gw.members.size;
    expect(info).toHaveBeenCalledWith({ listed: n, cached: n }, 'members: the role check read the server');
  });
});
