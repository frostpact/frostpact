import { ApplicationCommandOptionType, type ModalBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import type { AddPreview, AddResult, MemberAddService } from '../../../src/modules/members/addService.ts';
import { addReply, registerAddHandlers } from '../../../src/modules/members/handlers/add.ts';
import { manageCommands, registerManageHandlers } from '../../../src/modules/members/handlers/manage.ts';
import type { ManageService } from '../../../src/modules/members/manageService.ts';
import type { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { testIdentity } from '../../helpers/people.ts';
import { customIdsOf } from '../../fakes/payload.ts';

const actor: Actor = {
  identityId: testIdentity('staff-1'),
  discordUserId: 'staff-1',
  isAdmin: false,
  isModerator: false,
  allianceId: 1,
  level: 5,
};
const SID = '11111111-2222-3333-4444-555555555555';
const player = {
  fid: '123456789',
  nickname: 'FrostyChief',
  furnaceLevel: 80,
  kid: 5678,
  allianceTag: 'ELM',
  allianceRank: 'R3',
};
const found: AddPreview = {
  kind: 'found',
  sessionId: SID,
  userId: 'target',
  allianceTag: 'ELM',
  rank: 'R2',
  player,
};
const manual: AddPreview = {
  kind: 'manual',
  sessionId: SID,
  userId: 'target',
  allianceTag: 'ELM',
  rank: 'R2',
  fid: '987654321',
  nickname: 'Snow_y',
  furnaceLevel: 55,
};

function setup() {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const add = {
    start: vi.fn(async (): Promise<AddPreview> => found),
    checkSession: vi.fn(async () => undefined),
    enterDetails: vi.fn(async (): Promise<AddPreview> => manual),
    confirm: vi.fn(async (): Promise<AddResult> => ({
      userId: 'target',
      identityId: testIdentity('target'),
      allianceTag: 'ELM',
      rank: 'R2',
      notes: [s.noteNoDm],
    })),
    cancel: vi.fn(async () => undefined),
  };
  const manage = { changeRank: vi.fn(async () => undefined) };
  const ctx = {
    router,
    actors: { fromInteraction: vi.fn(async () => actor) },
    identities: { byDiscord: vi.fn(async (id: string) => testIdentity(id)) },
  } as unknown as ModuleContext;
  registerManageHandlers(
    ctx,
    manage as unknown as ManageService,
    {} as unknown as ReviewService,
    registerAddHandlers(ctx, add as unknown as MemberAddService),
  );
  return { router, add, manage };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;
const labelsOf = (payload: unknown) =>
  (
    (payload as { components?: { toJSON(): { components: { label?: string }[] } }[] }).components ?? []
  ).flatMap((row) => row.toJSON().components.map((c) => c.label));

describe('/member add', () => {
  it('is a subcommand of /member with user, player_id, the five ranks and an optional alliance', () => {
    expect(manageCommands[0]?.options?.find((o) => o.name === 'add')).toMatchObject({
      type: ApplicationCommandOptionType.Subcommand,
      options: [
        { name: 'user', type: ApplicationCommandOptionType.User, required: true },
        {
          name: 'player_id',
          type: ApplicationCommandOptionType.String,
          required: true,
          min_length: 6,
          max_length: 12,
        },
        {
          name: 'rank',
          type: ApplicationCommandOptionType.String,
          required: true,
          choices: ['R1', 'R2', 'R3', 'R4', 'R5'].map((r) => ({ name: r, value: r })),
        },
        { name: 'alliance', type: ApplicationCommandOptionType.String, required: false, max_length: 5 },
      ],
    });
  });

  it('defers, starts with the options and shows the preview with Confirm and Cancel', async () => {
    const { router, add, manage } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'command',
      commandName: 'member',
      subcommand: 'add',
      options: { user: { id: 'target' }, player_id: ' 123456789 ', rank: 'R2' },
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(add.start).toHaveBeenCalledWith(actor, {
      userId: 'target',
      fid: ' 123456789 ',
      rank: 'R2',
      allianceTag: null,
    });
    expect(manage.changeRank).not.toHaveBeenCalled();
    const reply = calls[1]?.payload;
    expect(contentOf(reply)).toBe(
      'Register <@target> in **ELM** as R2?\nFrostyChief · FC10 · State 5678 · In game: ELM (R3)',
    );
    expect(customIdsOf(reply)).toEqual([`members:add-confirm:v1:${SID}`, `members:add-cancel:v1:${SID}`]);
    expect(labelsOf(reply)).toEqual(['Confirm', 'Cancel']);
    expect((reply as { allowedMentions?: unknown }).allowedMentions).toEqual({ parse: [] });
  });

  it('passes the alliance option, and leaves the other subcommands to the manage handlers', async () => {
    const { router, add, manage } = setup();
    const withTag = fakeInteraction({
      kind: 'command',
      commandName: 'member',
      subcommand: 'add',
      options: { user: { id: 'target' }, player_id: '123456789', rank: 'R1', alliance: 'abc' },
    });
    await router.dispatch(withTag.interaction);
    expect(add.start).toHaveBeenCalledWith(actor, {
      userId: 'target',
      fid: '123456789',
      rank: 'R1',
      allianceTag: 'abc',
    });
    const rank = fakeInteraction({
      kind: 'command',
      commandName: 'member',
      subcommand: 'rank',
      options: { user: { id: 'target' }, rank: 'R3' },
    });
    await router.dispatch(rank.interaction);
    expect(manage.changeRank).toHaveBeenCalledWith(actor, testIdentity('target'), 'R3');
    expect(add.start).toHaveBeenCalledTimes(1);
  });

  it('shows the details entered by hand, and offers the form when the player is missing', () => {
    expect(contentOf(addReply(manual))).toBe(
      'Register <@target> in **ELM** as R2?\n**Snow\\_y** · FC5 · ⚠️ entered by hand',
    );
    expect(contentOf(addReply({ ...manual, furnaceLevel: null }))).toBe(
      'Register <@target> in **ELM** as R2?\n**Snow\\_y** · ⚠️ entered by hand',
    );
    const notFound = addReply({ kind: 'missing', sessionId: SID, fid: '123456789', reason: 'not_found' });
    expect(contentOf(notFound)).toBe(
      'Player 123456789 was not found on Whiteout Stats: enter the details by hand.',
    );
    expect(customIdsOf(notFound)).toEqual([`members:add-details:v1:${SID}`, `members:add-cancel:v1:${SID}`]);
    expect(labelsOf(notFound)).toEqual(['Enter details', 'Cancel']);
    expect(
      contentOf(addReply({ kind: 'missing', sessionId: SID, fid: '123456789', reason: 'unavailable' })),
    ).toBe('Whiteout Stats is not answering: enter the details by hand.');
  });

  it('Enter details checks the session, then opens the form as the first response', async () => {
    const { router, add } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'button',
      customId: `members:add-details:v1:${SID}`,
    });
    await router.dispatch(interaction);
    expect(add.checkSession).toHaveBeenCalledWith(SID, 'user-1');
    expect(calls.map((c) => c.method)).toEqual(['showModal']);
    const json = JSON.stringify((calls[0]?.payload as ModalBuilder).toJSON());
    expect(json).toContain(`"custom_id":"members:add-details-submit:v1:${SID}"`);
    expect(json).toContain('"title":"Register a player"');
    expect(json).toContain('"label":"In-game nickname"');
    expect(json).toContain('"label":"Furnace level (optional)"');
  });

  it('answers an expired preview without opening the form', async () => {
    const { router, add } = setup();
    add.checkSession.mockRejectedValueOnce(new UserFacingError(s.addExpired));
    const { interaction, calls } = fakeInteraction({
      kind: 'button',
      customId: `members:add-details:v1:${SID}`,
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['reply']);
    expect(contentOf(calls[0]?.payload)).toBe('This preview has expired: run /member add again.');
  });

  it('the form replaces the message with the preview of the details', async () => {
    const { router, add } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: `members:add-details-submit:v1:${SID}`,
      fromMessage: true,
      fields: { nickname: ' Snow_y ', furnace: 'FC5' },
    });
    await router.dispatch(interaction);
    expect(add.enterDetails).toHaveBeenCalledWith(SID, 'user-1', { nickname: ' Snow_y ', furnace: 'FC5' });
    expect(calls.map((c) => c.method)).toEqual(['deferUpdate', 'editReply']);
    expect(customIdsOf(calls[1]?.payload)).toEqual([
      `members:add-confirm:v1:${SID}`,
      `members:add-cancel:v1:${SID}`,
    ]);
  });

  it('Confirm replaces the preview with the outcome and the notes', async () => {
    const { router, add } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'button',
      customId: `members:add-confirm:v1:${SID}`,
    });
    await router.dispatch(interaction);
    expect(add.confirm).toHaveBeenCalledWith(SID, actor);
    expect(calls.map((c) => c.method)).toEqual(['deferUpdate', 'editReply']);
    expect(contentOf(calls[1]?.payload)).toBe(`✅ <@target> registered in **ELM** as R2.\n${s.noteNoDm}`);
    expect(customIdsOf(calls[1]?.payload)).toEqual([]);
  });

  it('Cancel replaces the preview, and an expired one says so', async () => {
    const { router, add } = setup();
    const cancel = fakeInteraction({ kind: 'button', customId: `members:add-cancel:v1:${SID}` });
    await router.dispatch(cancel.interaction);
    expect(add.cancel).toHaveBeenCalledWith(SID, 'user-1');
    expect(contentOf(cancel.calls[1]?.payload)).toBe('Cancelled: nothing changed.');
    expect(customIdsOf(cancel.calls[1]?.payload)).toEqual([]);
    add.confirm.mockRejectedValueOnce(new UserFacingError(s.addExpired));
    const confirm = fakeInteraction({ kind: 'button', customId: `members:add-confirm:v1:${SID}` });
    await router.dispatch(confirm.interaction);
    expect(contentOf(confirm.calls.at(-1)?.payload)).toBe(s.addExpired);
  });
});
