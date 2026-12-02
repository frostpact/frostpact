import { MessageFlags, type RepliableInteraction } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { PRIVATE_REPLY_TTL_MS, respond } from '../../../src/core/interactions/respond.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';

function fakeLogger() {
  const error = vi.fn();
  return { logger: { error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger, error };
}

describe('InteractionRouter', () => {
  it('dispatches slash commands by name', async () => {
    const { logger } = fakeLogger();
    const router = new InteractionRouter(logger);
    const handler = vi.fn(async () => {});
    router.command('setup', handler);
    const { interaction } = fakeInteraction({ kind: 'command', commandName: 'setup' });
    await router.dispatch(interaction);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('dispatches message commands and slash commands with the same name each to its own handler', async () => {
    const { logger } = fakeLogger();
    const router = new InteractionRouter(logger);
    const slash = vi.fn(async () => {});
    const menu = vi.fn(async () => {});
    router.command('Translate', slash);
    router.messageCommand('Translate', menu);
    const target = { id: 'm1', channelId: 'c1', content: 'Hola', author: { id: 'u2', bot: false } };
    const { interaction } = fakeInteraction({
      kind: 'messageCommand',
      commandName: 'Translate',
      targetMessage: target,
    });
    await router.dispatch(interaction);
    expect(menu).toHaveBeenCalledWith(interaction);
    expect(slash).not.toHaveBeenCalled();
    // The other way round: the slash command does not reach the handler of the menu.
    const { interaction: typed } = fakeInteraction({ kind: 'command', commandName: 'Translate' });
    await router.dispatch(typed);
    expect(slash).toHaveBeenCalledWith(typed);
    expect(menu).toHaveBeenCalledTimes(1);
  });

  it('answers unknown message commands', async () => {
    const { logger } = fakeLogger();
    const router = new InteractionRouter(logger);
    const { interaction, calls } = fakeInteraction({ kind: 'messageCommand', commandName: 'Gone' });
    await router.dispatch(interaction);
    expect((calls[0]?.payload as { content: string }).content).toBe(coreStrings.unknownInteraction);
  });

  it('dispatches components by route and passes the args', async () => {
    const { logger } = fakeLogger();
    const router = new InteractionRouter(logger);
    const handler = vi.fn(async () => {});
    router.component('members:approve', handler);
    const { interaction } = fakeInteraction({ kind: 'button', customId: 'members:approve:v1:42' });
    await router.dispatch(interaction);
    expect(handler).toHaveBeenCalledWith(interaction, ['42']);
  });

  it('shows UserFacingError messages privately', async () => {
    const { logger } = fakeLogger();
    const router = new InteractionRouter(logger);
    router.command('x', async () => {
      throw new UserFacingError('Nope.');
    });
    const { interaction, calls } = fakeInteraction({ kind: 'command', commandName: 'x' });
    await router.dispatch(interaction);
    expect(calls).toEqual([
      {
        method: 'reply',
        payload: {
          content: 'Nope.',
          allowedMentions: { parse: [] },
          flags: MessageFlags.Ephemeral,
          withResponse: true,
        },
      },
    ]);
  });

  it('hides unexpected errors behind a reference and logs them', async () => {
    const { logger, error } = fakeLogger();
    const router = new InteractionRouter(logger);
    router.command('x', async () => {
      throw new Error('db down');
    });
    const { interaction, calls } = fakeInteraction({ kind: 'command', commandName: 'x' });
    await router.dispatch(interaction);
    const content = (calls[0]?.payload as { content: string }).content;
    expect(content).toMatch(/ref: [0-9a-f]{6}/);
    expect(content).not.toContain('db down');
    expect(error).toHaveBeenCalledOnce();
  });

  it('answers stale or unknown buttons', async () => {
    const { logger } = fakeLogger();
    const router = new InteractionRouter(logger);
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'old:thing:v1' });
    await router.dispatch(interaction);
    expect((calls[0]?.payload as { content: string }).content).toBe(coreStrings.unknownInteraction);
  });

  it('edits the deferred reply instead of replying again', async () => {
    const { logger } = fakeLogger();
    const router = new InteractionRouter(logger);
    router.command('x', async () => {
      throw new UserFacingError('Late.');
    });
    const { interaction, calls } = fakeInteraction({ kind: 'command', commandName: 'x', deferred: true });
    await router.dispatch(interaction);
    expect(calls[0]?.method).toBe('editReply');
  });

  it('keeps a private reply while someone clicks on it, e.g. to open a form', async () => {
    vi.useFakeTimers();
    try {
      const { logger } = fakeLogger();
      const router = new InteractionRouter(logger);
      router.component('test:open-form', async () => {});
      const reply = { id: 'reply-1', flags: { has: () => true } };
      const earlier = {
        deferred: true,
        replied: false,
        editReply: vi.fn(async () => reply),
        deleteReply: vi.fn(async () => undefined),
      };
      await respond(earlier as unknown as RepliableInteraction, { content: 'step 1' });
      const click = fakeInteraction({ kind: 'button', customId: 'test:open-form:v1', messageId: 'reply-1' });
      await router.dispatch(click.interaction);
      await vi.advanceTimersByTimeAsync(PRIVATE_REPLY_TTL_MS);
      expect(earlier.deleteReply).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses duplicate registrations', () => {
    const { logger } = fakeLogger();
    const router = new InteractionRouter(logger);
    router.command('x', async () => {});
    expect(() => router.command('x', async () => {})).toThrow(/Duplicate/);
    router.messageCommand('y', async () => {});
    expect(() => router.messageCommand('y', async () => {})).toThrow(/Duplicate/);
  });
});
