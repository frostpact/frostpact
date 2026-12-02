import { SlashCommandBuilder } from 'discord.js';
import { UserFacingError } from '../../core/errors.ts';
import { deferEphemeral, respond } from '../../core/interactions/respond.ts';
import type { ModuleContext } from '../../core/module.ts';
import { membersStrings } from '../members/strings.ts';
import { unix } from '../structure/duration.ts';
import type { PortalDeps } from './deps.ts';
import { portalStrings } from './strings.ts';

export const portalCommands = [
  new SlashCommandBuilder()
    .setName('portal')
    .setDescription('Get your personal link to sign in to the portal')
    .toJSON(),
];

/** The text of the private reply of /portal: a new link for an approved member (the logic of the command). */
export async function portalLinkReply(
  deps: Pick<PortalDeps, 'identities' | 'members' | 'linkService'>,
  discordUserId: string,
  now = new Date(),
): Promise<string> {
  const identityId = await deps.identities.forDiscord(discordUserId);
  const member = await deps.members.get(identityId);
  const person = await deps.identities.person(identityId);
  if (!member || member.status !== 'approved' || !person) {
    throw new UserFacingError(membersStrings.onlyMembers);
  }
  const { url, expiresAt } = await deps.linkService.create({ identityId }, person, member.allianceId, now);
  return portalStrings.linkReply(url, unix(expiresAt));
}

export function registerPortalHandlers(ctx: ModuleContext, deps: PortalDeps): void {
  ctx.router.command('portal', async (i) => {
    await deferEphemeral(i);
    await respond(i, { content: await portalLinkReply(deps, i.user.id, deps.now()) });
  });
}
