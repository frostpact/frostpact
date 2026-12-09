import { GatewayIntentBits, Partials } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { clientOptions } from '../../../src/core/intents.ts';
import type { BotModule } from '../../../src/core/module.ts';

const mod = (extra: Partial<BotModule>): BotModule => ({
  name: 'x',
  commands: [],
  register: () => {},
  ...extra,
});

describe('clientOptions', () => {
  it('asks only for the server and its members when no module needs more', () => {
    const { intents, partials } = clientOptions([mod({}), mod({})]);
    expect({ intents, partials }).toEqual({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
      partials: [Partials.GuildMember],
    });
  });

  it('adds what the enabled modules ask for, once each', () => {
    const reactions = mod({
      intents: [GatewayIntentBits.GuildMessageReactions],
      partials: [Partials.Message, Partials.Reaction],
    });
    const { intents, partials } = clientOptions([
      reactions,
      mod({ intents: [GatewayIntentBits.GuildMessageReactions] }),
    ]);
    expect({ intents, partials }).toEqual({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessageReactions,
      ],
      partials: [Partials.GuildMember, Partials.Message, Partials.Reaction],
    });
  });
});
