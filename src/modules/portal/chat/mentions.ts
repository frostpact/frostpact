import type { AllianceRoleRef } from '../../../core/actor.ts';
import type { PermissionView } from '../../../core/gateway/types.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import { asIdentityId, type IdentityId } from '../../../core/identity/types.ts';
import type { ChannelAccess } from '../../bridge/access.ts';
import { mentionsByName } from '../../bridge/stored.ts';
import type { MemberRepo } from '../../members/memberRepo.ts';
import { portalStrings } from '../strings.ts';
import { expectedRoleIds } from '../../members/roles.ts';
import { MAX_NAMED, type ChatNames } from './names.ts';

const PORTAL_MENTION = /<portal:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/gi;
const USER_MENTION = /<@!?(\d{17,20})>/g;

export interface MentionContext {
  view: PermissionView;
  channelId: string;
  access: ChannelAccess;
  identities: IdentityRepo;
  members: MemberRepo;
  names: ChatNames;
  allianceRoles: readonly AllianceRoleRef[];
}

/**
 * The people a message already mentioned who have no Discord, and whose `@nickname` the new text still carries: the
 * server stores the nickname in place of the token, so an edit has no token left to resolve. They must still see the
 * channel. The same rule as a mention typed on Discord (`mentionsByName`): capitals, accents, Chinese,
 * the italic of Discord; a longer word that starts with the nickname is not the person.
 */
export async function keptMentions(
  text: string,
  previous: readonly IdentityId[],
  ctx: MentionContext,
): Promise<IdentityId[]> {
  const kept: IdentityId[] = [];
  for (const identityId of previous) {
    const person = await ctx.identities.person(identityId);
    if (person === null || person.discordUserId !== null) continue;
    const [member, main] = await Promise.all([
      ctx.members.get(identityId),
      ctx.members.mainAccount(identityId),
    ]);
    const name = main?.nickname ?? portalStrings.portalMember;
    if (!mentionsByName(text, name)) continue;
    const roles = [...expectedRoleIds(member, ctx.allianceRoles)];
    const sees =
      member?.status === 'approved' &&
      ctx.access.canView(
        ctx.view,
        { roleIds: roles, discordUserId: null, administrator: false, identityId },
        ctx.channelId,
      );
    if (sees) kept.push(identityId);
  }
  return kept;
}

/**
 * The mentions a person wrote in the portal: a person without Discord who sees the
 * channel becomes `@nickname` and the evidence of a mention; a server member who sees it stays `<@id>` and is pinged.
 * A token for someone who does not see the channel is plain text. A token for nobody stays as it is: the outbox masks
 * it, so no portal token is left for Discord.
 */
export async function resolveMentions(
  text: string,
  ctx: MentionContext,
): Promise<{ content: string; mentioned: IdentityId[]; users: string[] }> {
  const mentioned = new Set<IdentityId>();
  const users = new Set<string>();
  const replacements = new Map<string, string>();
  for (const [token, id] of text.matchAll(PORTAL_MENTION)) {
    if (replacements.has(token)) continue;
    const identityId = asIdentityId(id ?? '');
    const person = await ctx.identities.person(identityId);
    if (person === null) continue;
    const [member, main] = await Promise.all([
      ctx.members.get(identityId),
      ctx.members.mainAccount(identityId),
    ]);
    const roles = [...expectedRoleIds(member, ctx.allianceRoles)];
    const sees =
      person.discordUserId === null &&
      member?.status === 'approved' &&
      ctx.access.canView(
        ctx.view,
        { roleIds: roles, discordUserId: null, administrator: false, identityId },
        ctx.channelId,
      );
    if (sees) mentioned.add(identityId);
    replacements.set(token, `@${main?.nickname ?? portalStrings.portalMember}`);
  }
  const content = text.replace(PORTAL_MENTION, (token) => replacements.get(token) ?? token);
  // Each user once, and no more than a message can ping: the rest stays text.
  const wanted = [...new Set([...content.matchAll(USER_MENTION)].map((m) => m[1] ?? ''))].slice(0, MAX_NAMED);
  for (const userId of wanted) {
    const info = ctx.names.member(userId);
    if (
      !info ||
      !ctx.access.canView(
        ctx.view,
        { roleIds: info.roleIds, discordUserId: info.id, administrator: info.administrator },
        ctx.channelId,
      )
    ) {
      continue;
    }
    users.add(info.id);
    const identity = await ctx.identities.byDiscord(info.id);
    if (identity) mentioned.add(identity);
  }
  return { content, mentioned: [...mentioned], users: [...users] };
}
