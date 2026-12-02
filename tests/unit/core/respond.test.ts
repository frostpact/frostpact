import { MessageFlags, type RepliableInteraction } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepReply, PRIVATE_REPLY_TTL_MS, respond } from '../../../src/core/interactions/respond.ts';

/** An interaction whose reply is the message `messageId`; private unless `ephemeral` is false. */
function interaction(messageId: string, opts: { deferred?: boolean; ephemeral?: boolean } = {}) {
  const message = {
    id: messageId,
    flags: { has: (flag: number) => flag === MessageFlags.Ephemeral && (opts.ephemeral ?? true) },
  };
  const fake = {
    deferred: opts.deferred ?? false,
    replied: false,
    reply: vi.fn(async () => ({ resource: { message } })),
    editReply: vi.fn(async () => message),
    deleteReply: vi.fn(async () => undefined),
  };
  return { i: fake as unknown as RepliableInteraction, fake };
}

describe('private replies', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('replies privately without pings and deletes the reply 5 minutes later', async () => {
    const { i, fake } = interaction('m1');
    await respond(i, { content: 'hi' });
    expect(fake.reply).toHaveBeenCalledWith({
      content: 'hi',
      allowedMentions: { parse: [] },
      flags: MessageFlags.Ephemeral,
      withResponse: true,
    });
    await vi.advanceTimersByTimeAsync(PRIVATE_REPLY_TTL_MS - 1);
    expect(fake.deleteReply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.deleteReply).toHaveBeenCalledOnce();
  });

  it('starts the countdown again when the bot answers on the same message', async () => {
    const first = interaction('m2', { deferred: true });
    await respond(first.i, { content: 'step 1' });
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    const second = interaction('m2', { deferred: true });
    await respond(second.i, { content: 'step 2' });
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(first.fake.deleteReply).not.toHaveBeenCalled();
    expect(second.fake.deleteReply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(second.fake.deleteReply).toHaveBeenCalledOnce();
    expect(first.fake.deleteReply).not.toHaveBeenCalled();
  });

  it('keeps a reply that is in use, for example while a form opened from it is open', async () => {
    const { i, fake } = interaction('m3', { deferred: true });
    await respond(i, { content: 'step' });
    keepReply('m3');
    await vi.advanceTimersByTimeAsync(PRIVATE_REPLY_TTL_MS);
    expect(fake.deleteReply).not.toHaveBeenCalled();
  });

  it('never deletes a message posted in a channel', async () => {
    const { i, fake } = interaction('m4', { deferred: true, ephemeral: false });
    await respond(i, { content: 'card' });
    await vi.advanceTimersByTimeAsync(PRIVATE_REPLY_TTL_MS);
    expect(fake.deleteReply).not.toHaveBeenCalled();
  });

  it('ignores a reply that is already gone', async () => {
    const { i, fake } = interaction('m5');
    fake.deleteReply.mockRejectedValueOnce(new Error('Unknown Message'));
    await respond(i, { content: 'hi' });
    await vi.advanceTimersByTimeAsync(PRIVATE_REPLY_TTL_MS);
    expect(fake.deleteReply).toHaveBeenCalledOnce();
  });
});
