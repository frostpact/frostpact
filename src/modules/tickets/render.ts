import { ActionRowBuilder, ButtonStyle, EmbedBuilder, type ButtonBuilder } from 'discord.js';
import type { MessagePayloadLike } from '../../core/gateway/types.ts';
import { plain } from '../../core/text.ts';
import { formatFurnace, reviewFlags } from '../members/rules.ts';
import { membersStrings } from '../members/strings.ts';
import { unix } from '../structure/duration.ts';
import { FIELDS } from './forms.ts';
import { ticketsStrings as s } from './strings.ts';
import type { ApplicationForm, TicketRow, TicketType } from './types.ts';
import { ticketsButton } from './ui.ts';

export const TICKET_COLOR = 0x5865f2;

/** #0042 */
export function ticketNumber(id: number): string {
  return `#${String(id).padStart(4, '0')}`;
}

/** The channel name, also used in #bot-log and for the transcript: ticket-0042-support. */
export function ticketName(t: { id: number; type: TicketType }): string {
  return `ticket-${String(t.id).padStart(4, '0')}-${t.type}`;
}

export interface CardView {
  ticket: Pick<TicketRow, 'id' | 'type' | 'createdAt' | 'form'>;
  /** The author as text for Discord (IdentityRepo.discordText): a mention, or the nickname of a portal member. */
  author: string;
  /** Who claimed the ticket, as text; null when nobody did. */
  claimedBy: string | null;
  /** The reported person without Discord as text for Discord; null: the mention of reportedUserId. */
  reported: string | null;
  /** The alliance of the ticket: the one applied to, or the author's for support. */
  alliance: { tag: string; kid: number } | null;
}

/** The warnings of the registration card, from the lookup done at opening. */
export function applicationFlags(
  form: ApplicationForm,
  alliance: { tag: string; kid: number } | null,
): string[] {
  if (!alliance) return [];
  const flags = reviewFlags({
    allianceTag: alliance.tag,
    allianceKid: alliance.kid,
    account: {
      dataSource: form.player ? 'whiteoutstats' : 'manual',
      kid: form.player?.kid ?? null,
      ingameAllianceTag: form.player?.allianceTag ?? null,
    },
    previouslyApproved: form.previouslyApproved,
    // Application tickets are opened from Discord.
    portal: false,
  });
  if (form.lookup !== 'unavailable') return flags;
  return [s.flagLookupUnavailable, ...flags.filter((f) => f !== membersStrings.flagManual)];
}

/** A long text typed by the author, under its label. */
function section(label: string, text: string): string {
  return `**${label}**\n${plain(text)}`;
}

export function ticketEmbed(v: CardView): EmbedBuilder {
  const { ticket } = v;
  const { form } = ticket;
  const embed = new EmbedBuilder()
    .setTitle(s.cardTitle(ticketNumber(ticket.id), s.typeLabel[ticket.type], v.alliance?.tag ?? null))
    .setColor(TICKET_COLOR)
    .addFields(
      { name: 'Author', value: v.author, inline: true },
      { name: 'Opened', value: `<t:${unix(ticket.createdAt)}:f>`, inline: true },
      { name: 'Claimed by', value: v.claimedBy ?? s.nobody, inline: true },
    );
  switch (form.type) {
    case 'application': {
      const flags = applicationFlags(form, v.alliance);
      const p = form.player;
      return embed
        .setDescription(
          [flags.length > 0 ? flags.join('\n') : s.cardNoFlags, '', section(FIELDS.why.label, form.why)].join(
            '\n',
          ),
        )
        .addFields(
          { name: 'Player ID', value: form.fid, inline: true },
          { name: 'Nickname', value: p ? plain(p.nickname) : '?', inline: true },
          { name: 'Furnace', value: formatFurnace(p?.furnaceLevel ?? form.furnaceLevel), inline: true },
          { name: 'State', value: String(p?.kid ?? '?'), inline: true },
          {
            name: 'In game',
            value: p ? membersStrings.inGame(p.allianceTag, p.allianceRank) : membersStrings.inGameUnknown,
            inline: true,
          },
        );
    }
    case 'support':
      return embed
        .setDescription(section(FIELDS.description.label, form.description))
        .addFields({ name: FIELDS.topic.label, value: plain(form.topic) });
    case 'diplomacy':
      return embed
        .setDescription(section(FIELDS.message.label, form.message))
        .addFields(
          { name: FIELDS.allianceState.label, value: plain(form.allianceState), inline: true },
          { name: FIELDS.topic.label, value: plain(form.topic), inline: true },
        );
    case 'report': {
      const what = section(FIELDS.what.label, form.what);
      // A report on a Moderator: the line says why no Moderator sees it (access.ts).
      return embed
        .setDescription(form.reportedModerator ? [s.adminOnlyReport, '', what].join('\n') : what)
        .addFields({ name: 'Reported user', value: v.reported ?? `<@${form.reportedUserId}>` });
    }
  }
}

/** Claim · Add user · Close, plus Accept & register on applications. */
export function ticketButtons(t: { id: number; type: TicketType }): ActionRowBuilder<ButtonBuilder>[] {
  const buttons = [
    ticketsButton('claim', 'Claim', ButtonStyle.Primary, [t.id]),
    ticketsButton('add', 'Add user', ButtonStyle.Secondary, [t.id]),
    ticketsButton('close', 'Close', ButtonStyle.Danger, [t.id]),
  ];
  if (t.type === 'application') {
    buttons.push(ticketsButton('accept', 'Accept & register', ButtonStyle.Success, [t.id]));
  }
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)];
}

/**
 * The first message of a ticket: it pings the staff roles that see it (or the Admins) and the author.
 * `users` are the snowflakes to ping: the author's when they have Discord, none otherwise.
 */
export function openingCard(
  v: CardView,
  mentionRoleIds: readonly string[],
  users: readonly string[],
): MessagePayloadLike {
  return {
    content: s.openNotice(
      mentionRoleIds.map((id) => `<@&${id}>`),
      s.typeLabel[v.ticket.type],
      v.author,
    ),
    embeds: [ticketEmbed(v)],
    components: ticketButtons(v.ticket),
    allowedMentions: { roles: [...mentionRoleIds], users: [...users] },
  };
}

/** The card after a Claim: its text, with the mentions, stays as it was posted. */
export function cardUpdate(v: CardView): MessagePayloadLike {
  return { embeds: [ticketEmbed(v)], components: ticketButtons(v.ticket), allowedMentions: { parse: [] } };
}

/** A short message in the ticket: only `users` are pinged. */
export function notice(content: string, users: readonly string[] = []): MessagePayloadLike {
  return { content, allowedMentions: users.length > 0 ? { users: [...users] } : { parse: [] } };
}

/**
 * 72 hours without messages: it names who claimed the ticket (`who`, pinging `users`: none for a person without
 * Discord), otherwise it pings the staff roles of the opening.
 */
export function inactivityReminder(
  claimed: { who: string; users: readonly string[] } | null,
  roleIds: readonly string[],
): MessagePayloadLike {
  if (claimed !== null) {
    return { content: s.inactivityReminder([claimed.who]), allowedMentions: { users: [...claimed.users] } };
  }
  return {
    content: s.inactivityReminder(roleIds.map((id) => `<@&${id}>`)),
    allowedMentions: { roles: [...roleIds] },
  };
}
