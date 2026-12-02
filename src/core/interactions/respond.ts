import {
  MessageFlags,
  type ActionRowBuilder,
  type AttachmentBuilder,
  type EmbedBuilder,
  type Message,
  type MessageActionRowComponentBuilder,
  type RepliableInteraction,
} from 'discord.js';

export interface EphemeralPayload {
  content?: string;
  embeds?: EmbedBuilder[];
  components?: ActionRowBuilder<MessageActionRowComponentBuilder>[];
  files?: AttachmentBuilder[];
}

/**
 * Private replies disappear this long after the bot last answered on them. Discord lets the bot delete
 * them only while the interaction token is valid (15 minutes), so this must stay below that.
 */
export const PRIVATE_REPLY_TTL_MS = 5 * 60_000;

/** Pending deletions by message id. In memory: after a restart the old replies simply stay. */
const pendingDeletes = new Map<string, NodeJS.Timeout>();

/** Stops the countdown of a private reply that is in use again (a click on it, or a form sent from it). */
export function keepReply(messageId: string): void {
  clearTimeout(pendingDeletes.get(messageId));
  pendingDeletes.delete(messageId);
}

function deleteLater(interaction: RepliableInteraction, message: Message | null | undefined): void {
  // Only private replies: a deferUpdate on a channel message edits that message, which must stay.
  if (!message?.flags.has(MessageFlags.Ephemeral)) return;
  keepReply(message.id);
  const timer = setTimeout(() => {
    pendingDeletes.delete(message.id);
    // The user may have dismissed it already.
    interaction.deleteReply().catch(() => undefined);
  }, PRIVATE_REPLY_TTL_MS);
  timer.unref();
  pendingDeletes.set(message.id, timer);
}

/** Replies privately, or edits the deferred/previous reply. Never pings anyone; deleted after a while. */
export async function respond(interaction: RepliableInteraction, payload: EphemeralPayload): Promise<void> {
  const body = { ...payload, allowedMentions: { parse: [] } };
  if (interaction.deferred || interaction.replied) {
    deleteLater(interaction, await interaction.editReply(body));
    return;
  }
  const response = await interaction.reply({ ...body, flags: MessageFlags.Ephemeral, withResponse: true });
  deleteLater(interaction, response?.resource?.message);
}

export async function deferEphemeral(interaction: RepliableInteraction): Promise<void> {
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }
}
