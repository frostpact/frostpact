import type { ModalBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import {
  registerSuggestionHandlers,
  suggestionCommands,
} from '../../../src/modules/suggestions/handlers/suggestions.ts';
import { suggestionsStrings as s } from '../../../src/modules/suggestions/strings.ts';
import type { SuggestionService } from '../../../src/modules/suggestions/suggestionService.ts';
import type { SuggestionRow } from '../../../src/modules/suggestions/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';

const r5: Actor = {
  identityId: testIdentity('r5'),
  discordUserId: 'r5',
  isAdmin: false,
  isModerator: false,
  allianceId: 3,
  level: 5,
};
const suggestion: SuggestionRow = {
  id: 12,
  allianceId: 3,
  authorId: testIdentity('m1'),
  anonymous: true,
  title: 'More bear traps',
  body: 'Twice a day',
  authorName: null,
  status: 'rejected',
  statusReason: null,
  threadId: 'post-12',
  createdAt: new Date('2026-12-01T10:00:00Z'),
};

function setup() {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const service = {
    prepareNew: vi.fn(async () => undefined),
    create: vi.fn(async () => suggestion),
    vote: vi.fn(async (): Promise<1 | -1 | null> => 1),
    inThread: vi.fn(async (channelId: string | null) => {
      if (channelId !== 'post-12') throw new UserFacingError(s.notASuggestion);
      return suggestion;
    }),
    statusForm: vi.fn(async () => suggestion),
    setStatus: vi.fn(async () => suggestion),
    authorOf: vi.fn(async () => suggestion),
  };
  const identities = {
    person: vi.fn(async (id: string) => ({ id, discordUserId: id === testIdentity('m1') ? 'm1' : null })),
    discordText: vi.fn(async (p: { discordUserId: string | null }) =>
      p.discordUserId === null ? 'Frosty (portal)' : `<@${p.discordUserId}>`,
    ),
  };
  const ctx = {
    router,
    actors: { fromInteraction: vi.fn(async () => r5) },
    identities,
  } as unknown as ModuleContext;
  registerSuggestionHandlers(ctx, service as unknown as SuggestionService);
  return { router, service, identities };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;

/** Spies on deferReply; vitest numbers the calls of all spies and mocks in one sequence (invocationCallOrder). */
const spyDefer = (fake: ReturnType<typeof fakeInteraction>) =>
  vi.spyOn(fake.interaction as unknown as { deferReply: (payload: unknown) => Promise<void> }, 'deferReply');
const modalOf = (payload: unknown) => (payload as ModalBuilder).toJSON();
const command = (subcommand: string, options: Record<string, unknown> = {}, channelId = 'post-12') =>
  fakeInteraction({ kind: 'command', commandName: 'suggestion', subcommand, options, channelId });

describe('suggestion handlers', () => {
  it('has one /suggestion command with new, status and author', () => {
    const [suggestionCommand] = suggestionCommands;
    expect(suggestionCommand?.name).toBe('suggestion');
    expect(suggestionCommand?.options?.map((o) => o.name)).toEqual(['new', 'status', 'author']);
  });

  it('opens the form from New suggestion and /suggestion new as the first answer, after the checks', async () => {
    const { router, service } = setup();
    const button = fakeInteraction({ kind: 'button', customId: 'suggestions:new:v1' });
    await router.dispatch(button.interaction);
    expect(service.prepareNew).toHaveBeenCalledWith(r5);
    expect(button.calls.map((c) => c.method)).toEqual(['showModal']);
    expect(modalOf(button.calls[0]?.payload).custom_id).toBe('suggestions:new-submit:v1');
    const slash = command('new', {}, 'general');
    await router.dispatch(slash.interaction);
    expect(slash.calls.map((c) => c.method)).toEqual(['showModal']);
    service.prepareNew.mockRejectedValueOnce(new UserFacingError(s.tooSoon(1_800_000_000)));
    const refused = fakeInteraction({ kind: 'button', customId: 'suggestions:new:v1' });
    await router.dispatch(refused.interaction);
    expect(refused.calls.map((c) => [c.method, contentOf(c.payload)])).toEqual([
      ['reply', s.tooSoon(1_800_000_000)],
    ]);
  });

  it('reads the form, anonymous or not, and answers with the link to the post', async () => {
    const { router, service } = setup();
    const submit = fakeInteraction({
      kind: 'modal',
      customId: 'suggestions:new-submit:v1',
      fields: { title: 'More bear traps', description: 'Twice a day', anonymous: ['yes'] },
    });
    await router.dispatch(submit.interaction);
    expect(service.create).toHaveBeenLastCalledWith(r5, {
      title: 'More bear traps',
      description: 'Twice a day',
      anonymous: true,
    });
    expect(submit.calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(contentOf(submit.calls[1]?.payload)).toBe(s.created('post-12'));
    const signed = fakeInteraction({
      kind: 'modal',
      customId: 'suggestions:new-submit:v1',
      fields: { title: 'T', description: 'D', anonymous: ['no'] },
    });
    await router.dispatch(signed.interaction);
    expect(service.create).toHaveBeenLastCalledWith(r5, { title: 'T', description: 'D', anonymous: false });
  });

  it('defers the answer before calling the service, on every form, button and subcommand that defers', async () => {
    const { router, service } = setup();
    const cases = [
      [
        fakeInteraction({
          kind: 'modal',
          customId: 'suggestions:new-submit:v1',
          fields: { title: 'T', description: 'D', anonymous: ['no'] },
        }),
        service.create,
      ],
      [fakeInteraction({ kind: 'button', customId: 'suggestions:vote:v1:12:up' }), service.vote],
      [
        fakeInteraction({
          kind: 'modal',
          customId: 'suggestions:status-submit:v1:12',
          fields: { status: ['accepted'], reason: '' },
        }),
        service.setStatus,
      ],
      [command('status', { status: 'done' }), service.inThread],
      [command('author', { id: 12 }, 'bot-log'), service.authorOf],
    ] as const;
    for (const [fake, called] of cases) {
      const defer = spyDefer(fake);
      await router.dispatch(fake.interaction);
      expect(defer).toHaveBeenCalledTimes(1);
      expect(defer.mock.invocationCallOrder[0]).toBeLessThan(called.mock.invocationCallOrder.at(-1) ?? 0);
    }
  });

  it('saves a vote and answers privately, and says when it was removed', async () => {
    const { router, service } = setup();
    const up = fakeInteraction({ kind: 'button', customId: 'suggestions:vote:v1:12:up' });
    await router.dispatch(up.interaction);
    expect(service.vote).toHaveBeenLastCalledWith(r5, 12, 1);
    expect(contentOf(up.calls.at(-1)?.payload)).toBe(s.voteSaved(1));
    service.vote.mockResolvedValueOnce(null);
    const again = fakeInteraction({ kind: 'button', customId: 'suggestions:vote:v1:12:down' });
    await router.dispatch(again.interaction);
    expect(service.vote).toHaveBeenLastCalledWith(r5, 12, -1);
    expect(contentOf(again.calls.at(-1)?.payload)).toBe(s.voteRemoved);
    const broken = fakeInteraction({ kind: 'button', customId: 'suggestions:vote:v1:12:sideways' });
    await router.dispatch(broken.interaction);
    expect(contentOf(broken.calls.at(-1)?.payload)).toBe(coreStrings.unknownInteraction);
  });

  it('Change status opens the status form with the current status; the form and the command set it', async () => {
    const { router, service } = setup();
    const button = fakeInteraction({ kind: 'button', customId: 'suggestions:status:v1:12' });
    await router.dispatch(button.interaction);
    expect(service.statusForm).toHaveBeenCalledWith(r5, 12);
    expect(button.calls.map((c) => c.method)).toEqual(['showModal']);
    expect(modalOf(button.calls[0]?.payload).custom_id).toBe('suggestions:status-submit:v1:12');
    const submit = fakeInteraction({
      kind: 'modal',
      customId: 'suggestions:status-submit:v1:12',
      fields: { status: ['accepted'], reason: 'Good idea' },
    });
    await router.dispatch(submit.interaction);
    expect(service.setStatus).toHaveBeenLastCalledWith(r5, 12, 'accepted', 'Good idea');
    expect(contentOf(submit.calls.at(-1)?.payload)).toBe(s.statusChanged('Accepted'));
    await router.dispatch(command('status', { status: 'done' }).interaction);
    expect(service.setStatus).toHaveBeenLastCalledWith(r5, 12, 'done', '');
    const outside = command('status', { status: 'done' }, 'general');
    await router.dispatch(outside.interaction);
    expect(contentOf(outside.calls.at(-1)?.payload)).toBe(s.notASuggestion);
  });

  it('/suggestion author answers privately with the author', async () => {
    const { router, service } = setup();
    const lookup = command('author', { id: 12 }, 'bot-log');
    await router.dispatch(lookup.interaction);
    expect(service.authorOf).toHaveBeenCalledWith(r5, 12);
    expect(lookup.calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(contentOf(lookup.calls.at(-1)?.payload)).toBe(s.authorIs(12, '<@m1>', true));
    expect(lookup.calls.at(-1)?.payload).toMatchObject({ allowedMentions: { parse: [] } });
  });

  it('/suggestion author names an author without Discord by nickname, never by mention', async () => {
    const { router, service } = setup();
    service.authorOf.mockResolvedValueOnce({ ...suggestion, authorId: testIdentity('portal:founder') });
    const lookup = command('author', { id: 12 }, 'bot-log');
    await router.dispatch(lookup.interaction);
    expect(contentOf(lookup.calls.at(-1)?.payload)).toBe(s.authorIs(12, 'Frosty (portal)', true));
  });
});
