import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { welcomeApproved } from '../../../src/modules/members/welcome.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-24T10:00:00Z');

/** u1 approved as R2 in ELM straight in the database, in the server with the Guest role only. */
async function env() {
  const e = await membersEnv(db);
  const guest = await e.role('guest', null);
  await e.members.submitRequest(
    testIdentity('u1'),
    e.elm.id,
    lookedUp('123456789', { nickname: 'FrostyChief' }),
    t0,
  );
  const member = await e.members.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
  if (!member) throw new Error('could not approve u1');
  e.gw.addMember('u1', { roleIds: [guest] });
  const info = await e.gw.getMember('u1');
  if (!info) throw new Error('u1 is not in the server');
  return { ...e, member, info };
}

const sorted = (ids: Iterable<string> | undefined) => [...(ids ?? [])].sort();

describe('welcomeApproved', () => {
  it('gives the roles without Guest, renames, welcomes in the chat and sends the DM it is given', async () => {
    const { deps, gw, member, info, elm, role, channel, accountEvents } = await env();
    const heard: string[] = [];
    accountEvents.onGiftcodesOn('test', async (userId) => void heard.push(userId));
    const result = await welcomeApproved(deps, { info, member, alliance: elm, dm: 'Hello there' });
    expect(result.notes).toEqual([]);
    expect(result.main).toMatchObject({ fid: '123456789', nickname: 'FrostyChief', kind: 'main' });
    expect(heard).toEqual([testIdentity('u1')]);
    expect(sorted(gw.members.get('u1')?.roleIds)).toEqual(sorted([await role('member', elm.id)]));
    expect(gw.members.get('u1')?.nickname).toBe('[ELM] FrostyChief');
    expect(gw.messagesIn(await channel('chat', elm.id)).at(-1)).toEqual({
      content: s.welcomeMember('<@u1>', 'ELM'),
      allowedMentions: { users: ['u1'] },
    });
    expect(gw.dms).toEqual([
      { userId: 'u1', payload: { content: 'Hello there', allowedMentions: { parse: [] } } },
    ]);
  });

  it('turns each failed step into a note, in the order of the steps', async () => {
    const { deps, gw, member, info, elm } = await env();
    const fake = gw.members.get('u1');
    if (!fake) throw new Error('missing member');
    fake.owner = true;
    fake.dmOpen = false;
    gw.failOn = 'addRoles';
    const result = await welcomeApproved(deps, { info, member, alliance: elm, dm: 'Hello there' });
    expect(result.notes).toEqual([s.noteRolesFailed, s.noteNotRenamed, s.noteNoDm]);
    expect(gw.dms).toEqual([]);
  });
});
