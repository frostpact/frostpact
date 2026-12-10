import { MessageFlags, type ModalBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { MemberForum } from '../../../src/modules/writing/forumAccess.ts';
import { registerDraftHandlers, type DraftHandlerDeps } from '../../../src/modules/writing/handlers/draft.ts';
import type {
  WriteOutcome,
  WriteRequest,
  WritingDraft,
} from '../../../src/modules/writing/writingService.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';

const FORUM = '310000000000000001';
const SESSION = '5f0e3c1a-1b2c-4d3e-8f40-516273849abc';
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
]);
const open: MemberForum = {
  createPost: true,
  tags: [{ id: '11', name: 'Events' }],
  requireTag: true,
  linked: true,
};
const draft: WritingDraft = {
  id: 'd1',
  kind: 'create',
  origin: 'draft',
  forumId: FORUM,
  postId: null,
  language: 'en',
  title: 'Bear Trap',
  tagIds: ['11'],
  messages: ['# Bear Trap', 'Second'],
  changes: [],
  questions: [],
  current: null,
  createdAt: new Date('2026-12-06T10:00:00Z'),
  expiresAt: new Date('2026-12-07T10:00:00Z'),
  publishedPostId: null,
};

function setup(over: Partial<DraftHandlerDeps> = {}, outcome: WriteOutcome = { kind: 'written', draft }) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const write = vi.fn(async (_req: WriteRequest) => outcome);
  const sessions = {
    create: vi.fn(async () => SESSION),
    get: vi.fn(async (): Promise<unknown> => null),
    claim: vi.fn(async () => ({
      forumId: FORUM,
      images: [{ url: 'https://cdn.discordapp.com/a/1.png', size: 16 }],
    })),
    remove: vi.fn(async () => undefined),
  };
  const deps: DraftHandlerDeps = {
    service: { write },
    sessions,
    identities: { forDiscord: vi.fn(async () => 'id-1' as IdentityId) },
    forum: vi.fn(async () => open),
    download: vi.fn(async () => PNG),
    portalUrl: 'https://portal.example.org',
    ...over,
  };
  registerDraftHandlers(router, deps);
  return { router, deps, write, sessions };
}

const command = (options: Record<string, unknown> = {}) =>
  fakeInteraction({
    kind: 'command',
    commandName: 'draft',
    userId: 'm1',
    options: { forum: { id: FORUM }, ...options },
  });
const submit = (fields: Record<string, string> = {}) =>
  fakeInteraction({
    kind: 'modal',
    customId: `writing:draft-submit:v1:${SESSION}`,
    userId: 'm1',
    fields: { notes: 'bear trap at 12', language: '', title: '', ...fields },
  });

describe('/draft', () => {
  it('opens the form with the forum and the images kept in a session', async () => {
    const { router, sessions } = setup();
    const fake = command({
      image1: {
        url: 'https://cdn.discordapp.com/a/1.png',
        name: '1.png',
        contentType: 'image/png',
        size: 16,
      },
    });
    await router.dispatch(fake.interaction);
    expect(sessions.create).toHaveBeenCalledWith('m1', 'writing-draft', {
      forumId: FORUM,
      images: [{ url: 'https://cdn.discordapp.com/a/1.png', size: 16 }],
    });
    expect(fake.calls.map((c) => c.method)).toEqual(['showModal']);
    expect((fake.calls[0]?.payload as ModalBuilder).toJSON().custom_id).toBe(
      `writing:draft-submit:v1:${SESSION}`,
    );
  });

  it('says privately who cannot create posts there, and refuses an image the assistant cannot read', async () => {
    const closed = setup({ forum: vi.fn(async () => ({ ...open, createPost: false })) });
    const fake = command();
    await closed.router.dispatch(fake.interaction);
    expect(fake.calls[0]).toMatchObject({ method: 'reply', payload: { flags: MessageFlags.Ephemeral } });
    expect((fake.calls[0]?.payload as { content: string }).content).toBe(
      "You can't create posts in that forum.",
    );
    const { router } = setup();
    const big = command({
      image1: {
        url: 'https://cdn.discordapp.com/a/1.png',
        name: 'big.png',
        contentType: 'image/png',
        size: 5_000_000,
      },
    });
    await router.dispatch(big.interaction);
    expect((big.calls[0]?.payload as { content: string }).content).toBe(
      'Image 1: an image for the assistant can be up to 3.75 MB.',
    );
  });

  it('writes the draft from the form and answers privately, a code block per message, with Open in portal', async () => {
    const { router, write } = setup();
    const fake = submit({ language: 'Italiano', title: 'Trappola' });
    await router.dispatch(fake.interaction);
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        identityId: 'id-1',
        origin: 'draft',
        forumId: FORUM,
        language: 'it',
        input: expect.objectContaining({
          kind: 'create',
          language: 'Italian',
          title: 'Trappola',
          tagRequired: true,
        }),
      }),
    );
    expect(write.mock.calls[0]?.[0].input.images).toHaveLength(1);
    expect(fake.calls.map((c) => c.method)).toEqual(['deferReply', 'editReply', 'followUp', 'followUp']);
    const head = fake.calls[1]?.payload as { content: string; components: { toJSON(): unknown }[] };
    expect(JSON.stringify(head.components[0]?.toJSON())).toContain(
      'https://portal.example.org/portal/chat/forum/310000000000000001/new?draft=d1',
    );
    expect(fake.calls[2]?.payload).toMatchObject({
      flags: MessageFlags.Ephemeral,
      content: expect.stringContaining('```md\n# Bear Trap'),
    });
  });

  it('writes in English when the language is not recognised, and says so', async () => {
    const { router, write } = setup();
    const fake = submit({ language: 'Klingon' });
    await router.dispatch(fake.interaction);
    expect(write.mock.calls[0]?.[0]).toMatchObject({ language: 'en', input: { language: 'English' } });
    expect((fake.calls[1]?.payload as { content: string }).content).toContain(
      'The language was not recognised',
    );
  });

  it('has no Open in portal without the portal or for a forum that is not linked', async () => {
    const { router } = setup({ forum: vi.fn(async () => ({ ...open, linked: false })) });
    const fake = submit();
    await router.dispatch(fake.interaction);
    expect((fake.calls[1]?.payload as { components: unknown[] }).components).toEqual([]);
  });

  it('says when the form expired or there is no draft', async () => {
    const expired = setup({
      sessions: { create: vi.fn(), get: vi.fn(), claim: vi.fn(async () => null), remove: vi.fn() },
    });
    const fake = submit();
    await expired.router.dispatch(fake.interaction);
    expect((fake.calls[1]?.payload as { content: string }).content).toBe(
      'This form expired: use /draft again.',
    );
    const paused = setup({}, { kind: 'budget', until: new Date('2027-01-01T00:00:00Z') });
    const again = submit();
    await paused.router.dispatch(again.interaction);
    expect((again.calls[1]?.payload as { content: string }).content).toContain(
      'The writing help is paused until',
    );
  });

  describe('Try again', () => {
    const RETRY = '7a1b2c3d-1b2c-4d3e-8f40-516273849def';
    const typed = { notes: 'bear trap at 12', language: 'Italiano', title: 'Trappola' };
    const images = [{ url: 'https://cdn.discordapp.com/a/1.png', size: 16 }];
    const buttonOf = (payload: unknown) =>
      (
        payload as { components: { toJSON(): { components: Record<string, unknown>[] } }[] }
      ).components[0]?.toJSON().components[0];

    it.each([
      ['busy', { kind: 'busy' } as const, 'Your other draft is still being written: wait for it.'],
      [
        'limited',
        { kind: 'limited', retryAfterSeconds: 600 } as const,
        'You asked for many drafts in the last hour: try again in 10 min.',
      ],
      ['unavailable', { kind: 'unavailable' } as const, "The assistant didn't answer, try again."],
    ])('keeps what was typed and offers Try again after %s', async (_name, outcome, text) => {
      const { router, sessions } = setup({}, outcome);
      sessions.create.mockResolvedValue(RETRY);
      const fake = submit(typed);
      await router.dispatch(fake.interaction);
      expect(sessions.create).toHaveBeenCalledWith('m1', 'writing-draft', {
        forumId: FORUM,
        images,
        ...typed,
      });
      const reply = fake.calls[1]?.payload as { content: string };
      expect(reply.content).toBe(text);
      expect(buttonOf(reply)).toMatchObject({
        custom_id: `writing:draft-retry:v1:${RETRY}`,
        label: 'Try again',
        style: 2,
      });
    });

    it('offers no button when the wait is longer than the form lasts', async () => {
      const { router, sessions } = setup({}, { kind: 'limited', retryAfterSeconds: 3600 });
      const fake = submit(typed);
      await router.dispatch(fake.interaction);
      expect((fake.calls[1]?.payload as { content: string }).content).toBe(
        'You asked for many drafts in the last hour: try again in 60 min.',
      );
      expect((fake.calls[1]?.payload as { components?: unknown[] }).components).toBeUndefined();
      expect(sessions.create).not.toHaveBeenCalled();
    });

    it('deletes the session of the form once it is claimed', async () => {
      const { router, sessions } = setup();
      await router.dispatch(submit(typed).interaction);
      expect(sessions.remove).toHaveBeenCalledWith(SESSION);
    });

    it('has no button after refused, invalid or budget, or an image error', async () => {
      const outcomes: WriteOutcome[] = [
        { kind: 'refused' },
        { kind: 'invalid' },
        { kind: 'budget', until: new Date('2027-01-01T00:00:00Z') },
        { kind: 'no_credits' },
      ];
      for (const outcome of outcomes) {
        const { router, sessions } = setup({}, outcome);
        const fake = submit(typed);
        await router.dispatch(fake.interaction);
        expect((fake.calls[1]?.payload as { components?: unknown[] }).components).toBeUndefined();
        expect(sessions.create).not.toHaveBeenCalled();
      }
      const gone = setup({ download: vi.fn(async () => Promise.reject(new Error('gone'))) });
      const fake = submit(typed);
      await gone.router.dispatch(fake.interaction);
      expect((fake.calls[1]?.payload as { components?: unknown[] }).components).toBeUndefined();
      expect(gone.sessions.create).not.toHaveBeenCalled();
    });

    const retry = () =>
      fakeInteraction({ kind: 'button', customId: `writing:draft-retry:v1:${RETRY}`, userId: 'm1' });

    it('opens the form again with the three values, only the non-empty ones', async () => {
      const { router, sessions } = setup();
      sessions.get.mockResolvedValue({ forumId: FORUM, images, notes: 'n', title: '', language: 'Italiano' });
      const fake = retry();
      await router.dispatch(fake.interaction);
      expect(sessions.get).toHaveBeenCalledWith(RETRY, 'm1', 'writing-draft');
      expect(fake.calls.map((c) => c.method)).toEqual(['showModal']);
      const json = (fake.calls[0]?.payload as ModalBuilder).toJSON();
      expect(json.custom_id).toBe(`writing:draft-submit:v1:${RETRY}`);
      const inputs = json.components.map(
        (c) => (c as { component: { custom_id: string; value?: string } }).component,
      );
      expect(inputs.map((c) => [c.custom_id, c.value])).toEqual([
        ['notes', 'n'],
        ['language', 'Italiano'],
        ['title', undefined],
      ]);
    });

    it('says the form expired when the session is gone', async () => {
      const { router } = setup();
      const fake = retry();
      await router.dispatch(fake.interaction);
      expect(fake.calls[0]).toMatchObject({
        method: 'reply',
        payload: { content: 'This form expired: use /draft again.', flags: MessageFlags.Ephemeral },
      });
    });

    it('lets the reopened form be sent once: the session is claimed as before', async () => {
      const { router, sessions } = setup();
      sessions.claim
        .mockResolvedValueOnce({ forumId: FORUM, images: [] })
        .mockResolvedValueOnce(null as never);
      const send = () =>
        fakeInteraction({
          kind: 'modal',
          customId: `writing:draft-submit:v1:${RETRY}`,
          userId: 'm1',
          fields: { notes: 'n', language: '', title: '' },
        });
      const first = send();
      await router.dispatch(first.interaction);
      expect(sessions.claim).toHaveBeenCalledWith(RETRY, 'm1', 'writing-draft');
      expect(first.calls.map((c) => c.method)).toContain('followUp');
      const second = send();
      await router.dispatch(second.interaction);
      expect((second.calls[1]?.payload as { content: string }).content).toBe(
        'This form expired: use /draft again.',
      );
    });
  });
});
