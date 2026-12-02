import { PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { BOT_GUILD_PERMISSIONS } from '../../../src/core/botPermissions.ts';
import { loadTemplate, rolePermissions } from '../../../src/modules/structure/template.ts';

describe('BOT_GUILD_PERMISSIONS', () => {
  it('covers what the bot needs and never Administrator', () => {
    const bits = new PermissionsBitField([...BOT_GUILD_PERMISSIONS]);
    expect(bits.has(P.Administrator)).toBe(false);
    for (const needed of [
      P.ManageRoles,
      P.ManageChannels,
      P.ManageNicknames,
      P.ManageMessages,
      P.MentionEveryone,
      // The webhooks of the chat of the portal.
      P.ManageWebhooks,
      P.ReadMessageHistory,
    ]) {
      expect(bits.has(needed)).toBe(true);
    }
  });

  it('covers the permissions the bot gives the roles of the template, as Discord requires', () => {
    const bits = new PermissionsBitField([...BOT_GUILD_PERMISSIONS]).bitfield;
    for (const role of loadTemplate('config').roles) {
      expect(new PermissionsBitField((rolePermissions(role) ?? 0n) & ~bits).toArray()).toEqual([]);
    }
    expect(bits & P.BanMembers).toBe(0n);
  });
});
