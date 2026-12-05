import { PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, forumAbilities } from '../../../src/core/discordPermissions.ts';

const READ = P.ViewChannel | P.ReadMessageHistory;

describe('forumAbilities', () => {
  it('creates a post with Send Messages, attaches with Attach Files too, moderates with Manage Threads', () => {
    expect(forumAbilities(READ)).toEqual({
      createPost: false,
      attach: false,
      moderate: false,
      slowmodeExempt: false,
    });
    expect(forumAbilities(READ | P.SendMessagesInThreads).createPost).toBe(false);
    expect(forumAbilities(READ | P.SendMessages)).toMatchObject({ createPost: true, attach: false });
    expect(forumAbilities(READ | P.SendMessages | P.AttachFiles)).toMatchObject({
      createPost: true,
      attach: true,
    });
    expect(forumAbilities(READ | P.ManageThreads)).toMatchObject({ moderate: true, createPost: false });
    expect(forumAbilities(ALL_PERMISSIONS)).toEqual({
      createPost: true,
      attach: true,
      moderate: true,
      slowmodeExempt: true,
    });
  });

  it('needs to read the forum for everything but the slow mode, which Manage Messages or Manage Channels lift', () => {
    expect(forumAbilities(P.SendMessages | P.AttachFiles | P.ManageThreads)).toMatchObject({
      createPost: false,
      attach: false,
      moderate: false,
    });
    expect(forumAbilities(READ | P.ManageMessages).slowmodeExempt).toBe(true);
    expect(forumAbilities(READ | P.ManageChannels).slowmodeExempt).toBe(true);
  });
});
