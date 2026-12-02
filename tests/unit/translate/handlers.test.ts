import {
  ApplicationCommandType,
  DiscordAPIError,
  Events,
  MessageFlags,
  RESTJSONErrorCodes,
  type Client,
  type MessageReaction,
  type PartialMessageReaction,
  type PartialUser,
  type User,
} from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { IdentityRepo } from '../../../src/core/identity/identityRepo.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import { listenForFlags, onReaction } from '../../../src/modules/translate/handlers/reactions.ts';
import {
  registerTranslateHandlers,
  translateCommands,
} from '../../../src/modules/translate/handlers/translate.ts';
import type { ReactionService } from '../../../src/modules/translate/reactionService.ts';
import type { TranslateService } from '../../../src/modules/translate/translateService.ts';
import type { TranslateOutcome } from '../../../src/modules/translate/types.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { testIdentity } from '../../helpers/people.ts';

const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
const identities = { forDiscord: vi.fn(async (id: string) => testIdentity(id)) } as unknown as IdentityRepo;
const translated: TranslateOutcome = {
  kind: 'translated',
  text: 'Ciao',
  sourceLanguage: 'Spanish',
  cached: false,
};

function setup(outcome: TranslateOutcome = translated) {
  const router = new InteractionRouter(logger);
  const service = { translate: vi.fn(async () => outcome), limitPerHour: 30 };
  registerTranslateHandlers(router, service as unknown as TranslateService, identities);
  return { router, service };
}

const target = { id: 'm1', channelId: 'c1', content: 'Hola', author: { id: 'author', bot: false } };
const edited = (calls: { method: string; payload: unknown }[]) =>
  calls.find((c) => c.method === 'editReply')?.payload;

describe('translate commands', () => {
  it('adds Translate to my language to the message menu and /translate with 25 languages', () => {
    const [menu, slash] = translateCommands;
    expect(menu).toMatchObject({ name: 'Translate to my language', type: ApplicationCommandType.Message });
    expect(slash?.name).toBe('translate');
    const options = (slash as { options: { name: string; required?: boolean; choices?: unknown[] }[] })
      .options;
    expect(options.map((o) => [o.name, o.required ?? false])).toEqual([
      ['text', true],
      ['to', false],
    ]);
    expect(options[1]?.choices).toHaveLength(25);
  });
});

describe('Translate to my language', () => {
  it('translates the message into the language of the Discord client, privately', async () => {
    const { router, service } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'messageCommand',
      commandName: 'Translate to my language',
      userId: 'reader',
      locale: 'pt-BR',
      targetMessage: target,
    });
    await router.dispatch(interaction);
    expect(calls[0]).toEqual({ method: 'deferReply', payload: { flags: MessageFlags.Ephemeral } });
    expect(service.translate).toHaveBeenCalledWith({
      identityId: testIdentity('reader'),
      mode: 'menu',
      text: 'Hola',
      targetLanguage: 'Brazilian Portuguese',
      message: { id: 'm1', authorId: testIdentity('author') },
    });
    const payload = edited(calls) as { embeds: { toJSON(): unknown }[]; allowedMentions: unknown };
    expect(payload.allowedMentions).toEqual({ parse: [] });
    expect(payload.embeds[0]?.toJSON()).toMatchObject({
      description: 'Ciao',
      footer: { text: 'Spanish → Brazilian Portuguese' },
    });
  });

  it('says why there is no translation', async () => {
    const { router } = setup({ kind: 'already', cached: true });
    const { interaction, calls } = fakeInteraction({
      kind: 'messageCommand',
      commandName: 'Translate to my language',
      locale: 'it',
      targetMessage: target,
    });
    await router.dispatch(interaction);
    expect(edited(calls)).toMatchObject({ content: 'Already in Italian.' });
  });
});

describe('/translate', () => {
  it("translates the text into the chosen language, or the user's own", async () => {
    const { router, service } = setup();
    const run = async (options: Record<string, unknown>) => {
      const { interaction, calls } = fakeInteraction({
        kind: 'command',
        commandName: 'translate',
        userId: 'diplomat',
        locale: 'de',
        options,
      });
      await router.dispatch(interaction);
      return calls;
    };
    await run({ text: 'We propose a NAP', to: 'Russian' });
    await run({ text: 'We propose a NAP' });
    await run({ text: 'We propose a NAP', to: 'Klingon' });
    expect(service.translate.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      {
        identityId: testIdentity('diplomat'),
        mode: 'command',
        text: 'We propose a NAP',
        targetLanguage: 'Russian',
      },
      {
        identityId: testIdentity('diplomat'),
        mode: 'command',
        text: 'We propose a NAP',
        targetLanguage: 'German',
      },
      {
        identityId: testIdentity('diplomat'),
        mode: 'command',
        text: 'We propose a NAP',
        targetLanguage: 'German',
      },
    ]);
  });
});

describe('flag reactions', () => {
  const flags = new Map([['🇮🇹', 'Italian']]);
  const message = {
    id: 'm1',
    channelId: 'c1',
    author: { id: 'author' },
    content: 'Hola',
    guildId: 'guild-1',
  };

  function reaction(
    name: string | null,
    over: { id?: string | null; partial?: boolean; guildId?: string } = {},
  ) {
    const fetch = vi.fn(async () => ({ ...message, partial: false }));
    const value = {
      emoji: { name, id: over.id ?? null },
      message: { ...message, guildId: over.guildId ?? 'guild-1', partial: over.partial ?? true, fetch },
    };
    return { reaction: value as unknown as MessageReaction | PartialMessageReaction, fetch };
  }

  function deps() {
    const onFlag = vi.fn(async () => 'posted' as const);
    return {
      onFlag,
      deps: {
        guildId: 'guild-1',
        flags,
        logger,
        identities,
        reactions: { onFlag } as unknown as ReactionService,
      },
    };
  }

  const user = (bot = false) => ({ id: 'reader', bot }) as unknown as User | PartialUser;

  it('reads the message of a flag from the API and asks for its public translation', async () => {
    const { onFlag, deps: d } = deps();
    const { reaction: r, fetch } = reaction('🇮🇹');
    expect(await onReaction(r, user(), d)).toBe('posted');
    expect(fetch).toHaveBeenCalledOnce();
    expect(onFlag).toHaveBeenCalledWith({
      identityId: testIdentity('reader'),
      emoji: '🇮🇹',
      message: { id: 'm1', channelId: 'c1', authorId: testIdentity('author'), content: 'Hola' },
    });
  });

  it('reads the message from the API also when discord.js has it in its cache', async () => {
    // Without the GuildMessages intent no edit reaches the bot: the copy in the cache keeps the old text.
    const { onFlag, deps: d } = deps();
    const fetch = vi.fn(async () => ({ ...message, content: 'Rally at 21:00', partial: false }));
    const cached = {
      emoji: { name: '🇮🇹', id: null },
      message: { ...message, content: 'Rally at 20:00', partial: false, fetch },
    } as unknown as MessageReaction;
    expect(await onReaction(cached, user(), d)).toBe('posted');
    expect(fetch).toHaveBeenCalledOnce();
    expect(onFlag).toHaveBeenCalledWith({
      identityId: testIdentity('reader'),
      emoji: '🇮🇹',
      message: { id: 'm1', channelId: 'c1', authorId: testIdentity('author'), content: 'Rally at 21:00' },
    });
  });

  it('logs a message it cannot read (deleted, no access) as a warning, anything else as an error', async () => {
    const discordError = (code: number, status: number) =>
      new DiscordAPIError({ code, message: 'nope' }, code, status, 'GET', '/channels/c1/messages/m1', {});
    const failures: [unknown, 'warn' | 'error'][] = [
      [discordError(RESTJSONErrorCodes.UnknownMessage, 404), 'warn'],
      [discordError(RESTJSONErrorCodes.UnknownChannel, 404), 'warn'],
      [discordError(RESTJSONErrorCodes.MissingAccess, 403), 'warn'],
      [discordError(RESTJSONErrorCodes.MissingPermissions, 403), 'error'],
      [new Error('database down'), 'error'],
    ];
    for (const [err, level] of failures) {
      const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
      const { onFlag } = deps();
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const client = { on: (event: string, fn: (...args: unknown[]) => void) => listeners.set(event, fn) };
      listenForFlags(client as unknown as Client, {
        guildId: 'guild-1',
        flags,
        logger: log as unknown as Logger,
        identities,
        reactions: { onFlag } as unknown as ReactionService,
      });
      const fetch = vi.fn(async () => {
        throw err;
      });
      listeners.get(Events.MessageReactionAdd)?.(
        { emoji: { name: '🇮🇹', id: null }, message: { ...message, partial: true, fetch } },
        user(),
      );
      await vi.waitFor(() => expect(log.warn.mock.calls.length + log.error.mock.calls.length).toBe(1));
      expect(log[level]).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: 'm1' }),
        'could not handle a flag reaction',
      );
      expect(onFlag).not.toHaveBeenCalled();
    }
  });

  it('ignores bots, other emoji, custom emoji and other servers without reading the message', async () => {
    const { onFlag, deps: d } = deps();
    const cases = [
      { r: reaction('🇮🇹'), u: user(true) },
      { r: reaction('👍'), u: user() },
      { r: reaction('🇮🇹', { id: '123' }), u: user() },
      { r: reaction(null), u: user() },
      { r: reaction('🇮🇹', { guildId: 'other' }), u: user() },
    ];
    for (const { r, u } of cases) {
      expect(await onReaction(r.reaction, u, d)).toBe('ignored');
      expect(r.fetch).not.toHaveBeenCalled();
    }
    expect(onFlag).not.toHaveBeenCalled();
  });
});
