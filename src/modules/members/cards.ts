import { ActionRowBuilder, ButtonStyle, EmbedBuilder, type ButtonBuilder } from 'discord.js';
import type { MessagePayloadLike } from '../../core/gateway/types.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { Rank } from '../../core/permissions.ts';
import { formatFurnace, reviewFlags } from './rules.ts';
import { membersStrings as s } from './strings.ts';
import type { AccountData, ProfileData } from './types.ts';
import { membersButton, plain } from './ui.ts';

const COLORS = { pending: 0xf1c40f, approved: 0x2ecc71, rejected: 0xe74c3c, profile: 0x5865f2 } as const;

export interface ReviewView {
  identityId: IdentityId;
  /** The person as the text shows them: the mention, or the nickname for someone without Discord. */
  who: string;
  alliance: { tag: string; kid: number };
  account: AccountData | null;
  previouslyApproved: boolean;
  /** A person without Discord, who joined from the portal. */
  portal: boolean;
  r4RoleId: string | null;
}

export type ReviewOutcome =
  /** `by`: the reviewer as a text, already worked out (the mention or the nickname). */
  | { kind: 'approved'; by: string; rank: Rank; notes: readonly string[] }
  | { kind: 'rejected'; by: string; reason: string; notes: readonly string[] };

/** The request card in #{tag}-staff: open (with buttons and the R4 ping) or closed with its outcome. */
export function reviewCard(view: ReviewView, outcome?: ReviewOutcome): MessagePayloadLike {
  const { account } = view;
  const flags = account
    ? reviewFlags({
        allianceTag: view.alliance.tag,
        allianceKid: view.alliance.kid,
        account,
        previouslyApproved: view.previouslyApproved,
        portal: view.portal,
      })
    : [];
  const embed = new EmbedBuilder()
    .setTitle(s.cardTitle(view.alliance.tag))
    .setColor(outcome ? COLORS[outcome.kind] : COLORS.pending)
    .setDescription(flags.length > 0 ? flags.join('\n') : s.cardNoFlags)
    .addFields(
      { name: 'Discord', value: view.who, inline: true },
      { name: 'Player ID', value: account?.fid ?? '?', inline: true },
      { name: 'Nickname', value: account ? plain(account.nickname) : '?', inline: true },
      { name: 'Furnace', value: formatFurnace(account?.furnaceLevel ?? null), inline: true },
      { name: 'State', value: String(account?.kid ?? '?'), inline: true },
      {
        name: 'In game',
        value:
          account?.dataSource === 'whiteoutstats'
            ? s.inGame(account.ingameAllianceTag, account.ingameRank)
            : s.inGameUnknown,
        inline: true,
      },
    );
  if (outcome) {
    const result =
      outcome.kind === 'approved'
        ? s.cardApproved(outcome.by, outcome.rank)
        : s.cardRejected(outcome.by, plain(outcome.reason));
    embed.addFields({ name: 'Result', value: [result, ...outcome.notes].join('\n') });
    return {
      content: s.cardClosed(view.who),
      embeds: [embed],
      components: [],
      allowedMentions: { parse: [] },
    };
  }
  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    membersButton('approve', 'Approve', ButtonStyle.Success, [view.identityId]),
    membersButton('reject', 'Reject', ButtonStyle.Danger, [view.identityId]),
  );
  const mention = view.r4RoleId ? `<@&${view.r4RoleId}> ` : '';
  return {
    content: `${mention}${s.cardContent(view.who)}`,
    embeds: [embed],
    components: [buttons],
    allowedMentions: { roles: view.r4RoleId ? [view.r4RoleId] : [] },
  };
}

/** `who`: the person as a text (the mention, or the nickname for someone without Discord). */
export function profileEmbed(data: ProfileData, who: string): EmbedBuilder {
  const main = data.accounts.find((a) => a.kind === 'main');
  const farms = data.accounts.filter((a) => a.kind === 'farm');
  return new EmbedBuilder()
    .setTitle('Profile')
    .setColor(COLORS.profile)
    .setDescription(who)
    .addFields(
      { name: 'Alliance', value: data.allianceTag ?? '?', inline: true },
      { name: 'Rank', value: data.member.rank, inline: true },
      { name: 'Status', value: s.statusLabel[data.member.status], inline: true },
      {
        name: 'Main account',
        value: main
          ? s.accountLine(
              plain(main.nickname),
              main.fid,
              formatFurnace(main.furnaceLevel),
              main.kid,
              main.giftcodesEnabled,
            )
          : s.none,
      },
      {
        name: `Farm accounts (${farms.length})`,
        value:
          farms.length > 0
            ? farms.map((f) => s.farmLine(plain(f.nickname), f.fid, f.kid, f.giftcodesEnabled)).join('\n')
            : s.none,
      },
      ...data.sections,
    );
}
