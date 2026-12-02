import { ApplicationFlags, type ApplicationFlagsBitField } from 'discord.js';

/** Whether the application has the Message Content intent (full or limited), the toggle in the Developer Portal. */
export function messageContentEnabled(flags: Readonly<ApplicationFlagsBitField>): boolean {
  return (
    flags.has(ApplicationFlags.GatewayMessageContent) ||
    flags.has(ApplicationFlags.GatewayMessageContentLimited)
  );
}
