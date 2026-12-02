import { ApplicationFlags, ApplicationFlagsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { messageContentEnabled } from '../../../src/modules/tickets/intents.ts';

describe('messageContentEnabled', () => {
  it('is true with the full or the limited Message Content flag', () => {
    expect(messageContentEnabled(new ApplicationFlagsBitField(ApplicationFlags.GatewayMessageContent))).toBe(
      true,
    );
    expect(
      messageContentEnabled(new ApplicationFlagsBitField(ApplicationFlags.GatewayMessageContentLimited)),
    ).toBe(true);
  });

  it('is false with neither', () => {
    expect(messageContentEnabled(new ApplicationFlagsBitField(ApplicationFlags.GatewayGuildMembers))).toBe(
      false,
    );
    expect(messageContentEnabled(new ApplicationFlagsBitField())).toBe(false);
  });
});
