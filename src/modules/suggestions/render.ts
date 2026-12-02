import { ActionRowBuilder, ButtonStyle, EmbedBuilder, type ButtonBuilder } from 'discord.js';
import type { MessagePayloadLike } from '../../core/gateway/types.ts';
import { plain } from '../../core/text.ts';
import { suggestionsStrings as s } from './strings.ts';
import type { SuggestionRow, SuggestionStatus, VoteCounts } from './types.ts';
import { suggestionsButton } from './ui.ts';

export const SUGGESTION_COLOR = 0x5865f2;

const STATUS_COLOR: Record<SuggestionStatus, number> = {
  open: SUGGESTION_COLOR,
  under_review: 0xfee75c,
  accepted: 0x57f287,
  rejected: 0xed4245,
  done: 0x99aab5,
};

export type SuggestionView = Pick<
  SuggestionRow,
  'id' | 'anonymous' | 'body' | 'authorName' | 'status' | 'statusReason'
>;

/** The description, the signature ("by …" or "by Anonymous member"), the status and its reason. */
export function suggestionEmbed(v: SuggestionView): EmbedBuilder {
  const byline = v.anonymous ? s.byAnonymous : s.byAuthor(plain(v.authorName ?? '?'));
  const embed = new EmbedBuilder()
    .setColor(STATUS_COLOR[v.status])
    .setDescription(`${plain(v.body)}\n\n${byline}`)
    .addFields({ name: 'Status', value: s.statusLabel[v.status], inline: true })
    .setFooter({ text: s.footer(v.id) });
  if (v.statusReason) embed.addFields({ name: 'Reason', value: plain(v.statusReason) });
  return embed;
}

/** 👍 N · 👎 N · Change status. */
export function suggestionButtons(id: number, counts: VoteCounts): ActionRowBuilder<ButtonBuilder>[] {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      suggestionsButton('vote', `👍 ${counts.up}`, ButtonStyle.Secondary, [id, 'up']),
      suggestionsButton('vote', `👎 ${counts.down}`, ButtonStyle.Secondary, [id, 'down']),
      suggestionsButton('status', 'Change status', ButtonStyle.Secondary, [id]),
    ),
  ];
}

/** The first message of the post, as published and after every vote or status change. */
export function suggestionMessage(v: SuggestionView, counts: VoteCounts): MessagePayloadLike {
  return {
    embeds: [suggestionEmbed(v)],
    components: suggestionButtons(v.id, counts),
    allowedMentions: { parse: [] },
  };
}

/** Written in the post on a status change: it names who changed it (`who` is ready text), without pinging. */
export function statusNotice(
  status: SuggestionStatus,
  who: string,
  reason: string | null,
): MessagePayloadLike {
  return {
    content: s.statusNotice(s.statusLabel[status], who, reason === null ? null : plain(reason)),
    allowedMentions: { parse: [] },
  };
}

/** The DM to the author, also when the suggestion is anonymous. */
export function statusDm(title: string, status: SuggestionStatus, reason: string | null): MessagePayloadLike {
  return {
    content: s.statusDm(plain(title), s.statusLabel[status], reason === null ? null : plain(reason)),
    allowedMentions: { parse: [] },
  };
}
