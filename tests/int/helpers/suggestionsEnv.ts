import type { Db } from '../../../src/core/db/client.ts';
import { members, playerAccounts } from '../../../src/core/db/schema.ts';
import type { Notice } from '../../../src/core/notices.ts';
import type { Person } from '../../../src/core/identity/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import type { Rank } from '../../../src/core/permissions.ts';
import type { SuggestionsDeps } from '../../../src/modules/suggestions/deps.ts';
import { SuggestionRepo } from '../../../src/modules/suggestions/suggestionRepo.ts';
import { SuggestionService } from '../../../src/modules/suggestions/suggestionService.ts';
import type { SuggestionInput } from '../../../src/modules/suggestions/types.ts';
import { portalPerson } from '../../helpers/people.ts';
import { membersEnv } from './membersEnv.ts';
import { actorOf, moderatorOf } from './structureEnv.ts';

export const MINUTE = 60_000;
export const NOW = new Date('2026-12-01T10:00:00Z');
export const plus = (at: Date, ms: number) => new Date(at.getTime() + ms);

export const idea: SuggestionInput = {
  title: 'More bear traps',
  description: 'Twice a day, please',
  anonymous: false,
};

/** membersEnv (ELM main, ABC academy) on a Community server, so #suggestions exists with its tags. */
export async function suggestionsEnv(db: Db) {
  const e = await membersEnv(db);
  const repo = new SuggestionRepo(db);
  // What the suggestions service tells the portal: the tests read it.
  const told: Notice[] = [];
  e.deps.notices.on('test', async (n) => void told.push(n));
  const suggestionDeps: SuggestionsDeps = {
    repo,
    alliances: e.repo,
    setup: e.setup,
    gateway: () => e.gw,
    audit: e.audit,
    identities: e.identities,
    logger: e.logger,
    notices: e.deps.notices,
  };
  const forumId = (await e.setup.channelId('suggestions', null)) ?? '';
  const tags = new Map(((await e.gw.forumTags(forumId)) ?? []).map((t) => [t.name, t.id]));
  e.gw.addMember('admin', { displayName: 'Boss' });
  return {
    ...e,
    suggestionRepo: repo,
    suggestionDeps,
    told,
    service: new SuggestionService(suggestionDeps),
    forumId,
    /** The id of a tag of #suggestions. */
    tag: (name: string) => tags.get(name) ?? '',
    /** An Admin without alliance, in the server as "Boss". */
    admin: actorOf(0, null, 'admin', true),
    /** A user in the server with the Moderator role and no alliance, as an actor. */
    async moderator(userId: string) {
      e.gw.addMember(userId, { roleIds: [await e.role('moderator', null)], displayName: userId });
      return moderatorOf(userId);
    },
    /** An approved member in the server with the roles of the rank, as an actor. */
    async member(userId: string, allianceId: number, rank: Rank, fid: string, displayName = userId) {
      e.gw.addMember(userId, { displayName });
      await e.approved(userId, allianceId, rank, fid);
      return actorOf(rank === 'R5' ? 5 : rank === 'R4' ? 4 : 1, allianceId, userId);
    },
    /** An approved member without Discord (a portal member) with a main account, who never reaches the gateway. */
    async portalMember(
      name: string,
      allianceId: number,
      nickname: string,
    ): Promise<{ person: Person; actor: Actor }> {
      const person = await portalPerson(db, name);
      await db.insert(members).values({ identityId: person.id, allianceId, status: 'approved', rank: 'R2' });
      await db.insert(playerAccounts).values({
        fid: `fid-${name}`,
        identityId: person.id,
        kind: 'main',
        nickname,
        dataSource: 'manual',
      });
      const actor: Actor = {
        identityId: person.id,
        discordUserId: null,
        isAdmin: false,
        isModerator: false,
        allianceId,
        level: 1,
      };
      return { person, actor };
    },
    /** Everything Discord shows of a post: its title, tags and messages, as JSON. */
    shown(threadId: string): string {
      const post = e.gw.posts.get(threadId);
      const messages = e.gw.messagesIn(threadId).map((m) => ({
        content: m.content,
        embeds: m.embeds?.map((x) => x.toJSON()),
        components: m.components?.map((x) => x.toJSON()),
      }));
      return JSON.stringify({ name: post?.name, tags: post?.tagIds, messages });
    },
  };
}
