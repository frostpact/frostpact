import { IdentityLinkRequests } from '../../../src/core/identity/linkRequests.ts';
import { AccountEvents } from '../../../src/core/accountEvents.ts';
import type { Db } from '../../../src/core/db/client.ts';
import type { Rank } from '../../../src/core/permissions.ts';
import { ProfileSections } from '../../../src/core/profileSections.ts';
import { Notices } from '../../../src/core/notices.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { WebSessionStore } from '../../../src/core/web/sessions.ts';
import { portalSessionsOf, type MembersDeps } from '../../../src/modules/members/deps.ts';
import { MemberRepo } from '../../../src/modules/members/memberRepo.ts';
import { RoleSync } from '../../../src/modules/members/roleSync.ts';
import type { MemberRow } from '../../../src/modules/members/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { FakePlayerData } from '../../fakes/fakePlayerData.ts';
import { personOf, testIdentity } from '../../helpers/people.ts';
import { structureEnv } from './structureEnv.ts';

/** structureEnv with ELM (main) and ABC (academy), plus what the members services need. */
export async function membersEnv(db: Db) {
  const e = await structureEnv(db, {
    alliances: [
      { tag: 'ELM', kind: 'main' },
      { tag: 'ABC', kind: 'academy' },
    ],
  });
  const [elm, abc] = e.created;
  if (!elm || !abc) throw new Error('membersEnv needs two alliances');
  const provider = new FakePlayerData();
  const scheduler = new Scheduler(db, e.logger);
  const members = new MemberRepo(db);
  const roles = new RoleSync({ managed: e.managed, gateway: () => e.gw });
  const userData = new UserDataRegistry();
  const profileSections = new ProfileSections();
  const accountEvents = new AccountEvents();
  const deps: MembersDeps = {
    repo: members,
    alliances: e.repo,
    setup: e.setup,
    gateway: () => e.gw,
    roles,
    audit: e.audit,
    identities: e.identities,
    linkRequests: new IdentityLinkRequests(db),
    portal: { open: true },
    portalSessions: portalSessionsOf(new WebSessionStore(db)),
    scheduler,
    provider,
    logger: e.logger,
    guildId: 'guild-1',
    maxFarmAccounts: 2,
    giftcodes: false,
    userData,
    profileSections,
    accountEvents,
    notices: new Notices(),
  };
  const role = async (key: string, allianceId: number | null) =>
    (await e.setup.roleId(key, allianceId)) ?? '';
  const channel = async (key: string, allianceId: number | null) =>
    (await e.setup.channelId(key, allianceId)) ?? '';
  const setupMessages = new Set(e.gw.messages.keys());
  /** Messages posted in a channel after the setup (so without the panels), oldest first. */
  const posts = (channelId: string) =>
    [...e.gw.messages]
      .filter(([id, m]) => m.channelId === channelId && !setupMessages.has(id))
      .map(([id, m]) => ({ id, payload: m.payload }));
  /** An approved member (a test person by name) straight in the database, in the server with the roles of their rank. */
  const approved = async (
    name: string,
    allianceId: number,
    rank: Rank,
    fid: string,
    nickname?: string,
  ): Promise<MemberRow> => {
    const person = personOf(name);
    await members.submitRequest(
      person.id,
      allianceId,
      lookedUp(fid, nickname ? { nickname } : {}),
      new Date(),
    );
    const row = await members.approve(person.id, rank, testIdentity('seed'), new Date());
    if (!row) throw new Error(`could not approve ${name}`);
    if (!e.gw.members.has(name)) e.gw.addMember(name);
    await roles.apply(name, row);
    return row;
  };
  return {
    ...e,
    deps,
    provider,
    scheduler,
    members,
    roles,
    userData,
    profileSections,
    accountEvents,
    role,
    channel,
    posts,
    approved,
    elm,
    abc,
  };
}
