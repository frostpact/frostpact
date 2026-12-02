import type { MemberInfo } from '../../core/gateway/types.ts';
import type { Alliance } from '../structure/allianceRepo.ts';
import { plain } from '../../core/text.ts';
import { bestEffort, bestEffortValue } from './bestEffort.ts';
import { personOfMember, type MembersDeps } from './deps.ts';
import { discordNickname } from './rules.ts';
import { membersStrings as s } from './strings.ts';
import type { MemberRow, PlayerAccount } from './types.ts';

export interface Welcome {
  /**
   * The user as the server has them, read before the approval was saved: the roles are worked out from it. Null for
   * a person without Discord.
   */
  info: MemberInfo | null;
  /** The member row, already approved. */
  member: MemberRow;
  alliance: Alliance;
  /** The private message to the new member. */
  dm: string;
}

export interface WelcomeResult {
  /** One line for the staff per failed step, in the order of the steps. */
  notes: string[];
  /** The main account read for the nickname; null when there is none or it could not be read. */
  main: PlayerAccount | null;
}

/** The roles of the member's rank, Guest removed; one note when it fails. Shared by the approval and the link to Discord. */
export async function applyRoles(deps: MembersDeps, info: MemberInfo, member: MemberRow): Promise<string[]> {
  const { roles } = deps;
  const rolesOk = await bestEffort(deps.logger, 'role update', async () => {
    const guestId = await deps.setup.roleId('guest', null);
    return roles.applyTo(info, member, await roles.refs(), guestId ? [guestId] : []);
  });
  return rolesOk ? [] : [s.noteRolesFailed];
}

/** The nickname `[TAG] name` of the main account; one note when it fails. */
export async function renameMember(
  deps: MembersDeps,
  discordUserId: string,
  alliance: Pick<Alliance, 'tag'>,
  main: Pick<PlayerAccount, 'nickname'>,
): Promise<string[]> {
  const renamed = await bestEffort(deps.logger, 'nickname', () =>
    deps.gateway().setNickname(discordUserId, discordNickname(alliance.tag, main.nickname)),
  );
  return renamed ? [] : [s.noteNotRenamed];
}

/**
 * What follows an approval, from the review card and from /member add: the gift code event, the roles
 * (Guest removed), the nickname, the welcome in #{tag}-chat and the private message. The member is already
 * approved: from here on a failed step is a note for the staff, never an error.
 */
export async function welcomeApproved(deps: MembersDeps, welcome: Welcome): Promise<WelcomeResult> {
  const { logger } = deps;
  const { info, member, alliance } = welcome;
  const { identityId, discordUserId } = member;
  const gw = deps.gateway();
  // The accounts of an approved member take gift codes (on by default): the other modules hear it at once. A
  // failing listener is only logged (AccountEvents).
  await deps.accountEvents.giftcodesOn(identityId, logger);
  const notes: string[] = [];
  // A person without Discord (a portal member) has no roles to give.
  if (info !== null) notes.push(...(await applyRoles(deps, info, member)));
  // undefined: the read failed (logged); null: no main account, nothing to rename.
  const read = await bestEffortValue(logger, 'main account', () => deps.repo.mainAccount(identityId));
  if (read === undefined) notes.push(s.noteNoMainAccount);
  const main = read ?? null;
  // No Discord nickname to change for a person without Discord.
  if (main && discordUserId !== null)
    notes.push(...(await renameMember(deps, discordUserId, alliance, main)));
  const chat = await bestEffortValue(logger, 'chat channel', () => deps.setup.channelId('chat', alliance.id));
  if (chat) {
    // Without Discord the welcome names the person by nickname and pings nobody.
    await bestEffort(logger, 'welcome message', async () =>
      gw.sendMessage(chat, {
        content:
          discordUserId !== null
            ? s.welcomeMember(await deps.identities.discordText(personOfMember(member)), alliance.tag)
            : s.welcomePortalMember(plain(main?.nickname ?? 'a new member'), alliance.tag),
        allowedMentions: { users: discordUserId !== null ? [discordUserId] : [] },
      }),
    );
  }
  // No private message for a person without Discord.
  if (discordUserId !== null) {
    const dm = await bestEffort(logger, 'approval DM', () =>
      gw.sendDm(discordUserId, { content: welcome.dm, allowedMentions: { parse: [] } }),
    );
    if (!dm) notes.push(s.noteNoDm);
  }
  return { notes, main };
}
