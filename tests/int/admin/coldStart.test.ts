import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { DiscordGuildGateway } from '../../../src/core/gateway/discord.ts';
import type { GuildGateway } from '../../../src/core/gateway/types.ts';
import { auditLog } from '../../../src/core/db/schema.ts';
import type { Overview } from '../../../src/modules/admin/api/types.ts';
import { adminStrings } from '../../../src/modules/admin/strings.ts';
import { rateLimitedGuild } from '../../fakes/fakeMembersGuild.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/**
 * The panel right after a restart (seen in production after a deploy): the role check of the members module has
 * just read every member, and Discord refuses the directory's own read for 29 s (gateway opcode 8 rate limited). The
 * read goes through the real DiscordGuildGateway; every other call of the gateway stays on the fake.
 */
async function coldStart(cached: number) {
  const { guild } = rateLimitedGuild(3, cached);
  const discord = new DiscordGuildGateway(guild);
  const box: { gw: GuildGateway | null } = { gw: null };
  const e = await adminEnv(db, {
    gateway: () => {
      if (!box.gw) throw new Error('not ready');
      return box.gw;
    },
  });
  box.gw = new Proxy(e.gw, {
    get: (target, key) =>
      key === 'listMembers'
        ? (...args: Parameters<GuildGateway['listMembers']>) => discord.listMembers(...args)
        : Reflect.get(target, key),
  });
  return e;
}

describe('the first read of the server members after a restart', () => {
  it('answers a retryable 503, never a 500, while Discord refuses the read and the cache misses members', async () => {
    const e = await coldStart(2);
    const res = await e.get('/api/admin/overview', await e.signIn('root'));
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('29');
    expect(await res.json()).toEqual({ error: { code: 'starting', message: adminStrings.membersBusy } });
  });

  it('reads the names from the cache of discord.js when it has every member', async () => {
    const e = await coldStart(3);
    // The log row of a member of the server: the Admin's Overview names its actor from the directory.
    await db.insert(auditLog).values({
      actorId: testIdentity('300000000000000000'),
      action: 'member.rank',
      target: '<@300000000000000002>',
      details: {},
      at: NOW,
    });
    const res = await e.get('/api/admin/overview', await e.signIn('root'));
    expect(res.status).toBe(200);
    const o = (await res.json()) as Overview;
    expect(o.activity?.map((a) => [a.actor.name, a.targetText])).toEqual([['Player0', '@Player2']]);
  });
});
