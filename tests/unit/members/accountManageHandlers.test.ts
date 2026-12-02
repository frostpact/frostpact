import type { ModalBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import type { AccountService } from '../../../src/modules/members/accountService.ts';
import type { MembersDeps } from '../../../src/modules/members/deps.ts';
import { registerAccountHandlers } from '../../../src/modules/members/handlers/account.ts';
import { registerManageHandlers } from '../../../src/modules/members/handlers/manage.ts';
import { ManageService } from '../../../src/modules/members/manageService.ts';
import type { PendingEntry, ReviewService } from '../../../src/modules/members/reviewService.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { FakeGateway } from '../../fakes/fakeGateway.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { testIdentity } from '../../helpers/people.ts';
import { customIdsOf } from '../../fakes/payload.ts';

const actor: Actor = {
  identityId: testIdentity('staff-1'),
  discordUserId: 'staff-1',
  isAdmin: false,
  isModerator: false,
  allianceId: 1,
  level: 4,
};

/** The identity repo as the handlers use it: every Discord user is a known person. */
function fakeIdentities() {
  return {
    forDiscord: vi.fn(async (id: string) => testIdentity(id)),
    byDiscord: vi.fn(async (id: string) => (id === 'stranger' ? null : testIdentity(id))),
  };
}

function setup(redeem = true) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const accounts = {
    profile: vi.fn(),
    becomeGuest: vi.fn(),
    addFarm: vi.fn(),
    addFarmManual: vi.fn(),
    removeFarm: vi.fn(),
    setGiftcodes: vi.fn(),
    unregister: vi.fn(async () => undefined),
  };
  const manage = {
    changeRank: vi.fn(async () => undefined),
    transfer: vi.fn(),
    removeFromAlliance: vi.fn(),
    setDiplomat: vi.fn(),
  };
  const review = { pending: vi.fn(async (): Promise<PendingEntry[]> => []) };
  const ctx = {
    router,
    actors: { fromInteraction: vi.fn(async () => actor) },
    identities: fakeIdentities(),
    alliances: { listActive: vi.fn(async () => []) },
  } as unknown as ModuleContext;
  registerAccountHandlers(ctx, accounts as unknown as AccountService, redeem);
  registerManageHandlers(
    ctx,
    manage as unknown as ManageService,
    review as unknown as ReviewService,
    vi.fn(async () => undefined),
  );
  return { router, accounts, manage, review };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;

describe('member and staff handlers', () => {
  it('/member rank defers, then changes the rank', async () => {
    const { router, manage } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'command',
      commandName: 'member',
      subcommand: 'rank',
      options: { user: { id: 'target' }, rank: 'R3' },
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(manage.changeRank).toHaveBeenCalledWith(actor, testIdentity('target'), 'R3');
    expect(contentOf(calls[1]?.payload)).toBe(s.rankChanged('<@target>', 'R3'));
  });

  it('Manage member asks for the rank when the action is a rank change', async () => {
    const { router, manage } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: 'members:manage-submit:v1',
      fields: { user: ['target'], action: ['rank'] },
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(contentOf(calls[1]?.payload)).toBe(s.manageMissingRank);
    expect(manage.changeRank).not.toHaveBeenCalled();
  });

  it('caps the pending list so the reply stays under 2,000 characters', async () => {
    const { router, review } = setup();
    const id = '1234567890123456789';
    review.pending.mockResolvedValueOnce(
      Array.from({ length: 15 }, () => ({
        identityId: testIdentity(id),
        who: `<@${id}>`,
        requestedAt: new Date('2026-11-15T10:00:00Z'),
        link: `https://discord.com/channels/${id}/${id}/${id}`,
      })),
    );
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'members:pending:v1:1' });
    await router.dispatch(interaction);
    const content = contentOf(calls.at(-1)?.payload) ?? '';
    expect(content.split('\n').filter((l) => l.startsWith('• '))).toHaveLength(12);
    expect(content).toContain(s.pendingMore(3));
    expect(content.length).toBeLessThan(2000);
  });

  it('/unregister asks for confirmation first', async () => {
    const { router, accounts } = setup();
    const { interaction, calls } = fakeInteraction({ kind: 'command', commandName: 'unregister' });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['reply']);
    expect(contentOf(calls[0]?.payload)).toBe(s.unregisterConfirm);
    expect(customIdsOf(calls[0]?.payload)).toEqual(['members:unregister-confirm:v1']);
    expect(accounts.unregister).not.toHaveBeenCalled();
  });

  const ownProfile = {
    identityId: testIdentity('user-1'),
    member: {
      identityId: testIdentity('user-1'),
      discordUserId: 'user-1',
      allianceId: 1,
      rank: 'R2',
      status: 'approved',
      reviewMessageId: null,
      requestedAt: new Date(0),
      approvedBy: null,
      approvedAt: null,
      rejectedReason: null,
      rejectedAt: null,
      previouslyApproved: false,
    },
    allianceTag: 'ELM',
    accounts: [],
    sections: [],
  };

  it('My profile shows Delete my data for your own registration', async () => {
    const { router, accounts } = setup();
    accounts.profile.mockResolvedValue(ownProfile);
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'members:profile:v1' });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    const payload = calls[1]?.payload as { embeds?: unknown[] };
    expect(payload.embeds).toHaveLength(1);
    expect(customIdsOf(payload)).toEqual(['members:unregister-start:v1']);
  });

  it("someone else's profile has no Delete my data button", async () => {
    const { router, accounts } = setup();
    accounts.profile.mockResolvedValue({ ...ownProfile, identityId: testIdentity('other') });
    const { interaction, calls } = fakeInteraction({
      kind: 'command',
      commandName: 'profile',
      options: { user: { id: 'other' } },
    });
    await router.dispatch(interaction);
    const payload = calls[1]?.payload as { embeds?: unknown[] };
    expect(payload.embeds).toHaveLength(1);
    expect(customIdsOf(payload)).toEqual([]);
  });

  it('Delete my data asks for confirmation without deleting', async () => {
    const { router, accounts } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'button',
      customId: 'members:unregister-start:v1',
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['reply']);
    expect(contentOf(calls[0]?.payload)).toBe(s.unregisterConfirm);
    expect(customIdsOf(calls[0]?.payload)).toEqual(['members:unregister-confirm:v1']);
    expect(accounts.unregister).not.toHaveBeenCalled();
  });

  it('the confirmation deletes the registration and replaces the prompt', async () => {
    const { router, accounts } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'button',
      customId: 'members:unregister-confirm:v1',
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferUpdate', 'editReply']);
    expect(accounts.unregister).toHaveBeenCalledWith(testIdentity('user-1'));
    expect(contentOf(calls[1]?.payload)).toBe(s.unregistered);
    expect(customIdsOf(calls[1]?.payload)).toEqual([]);
  });

  it('/account giftcodes defers, then says what changed', async () => {
    const { router, accounts } = setup();
    accounts.setGiftcodes.mockResolvedValue(2);
    const { interaction, calls } = fakeInteraction({
      kind: 'command',
      commandName: 'account',
      subcommand: 'giftcodes',
      options: { state: 'on' },
    });
    await router.dispatch(interaction);
    expect(accounts.setGiftcodes).toHaveBeenCalledWith(testIdentity('user-1'), true, undefined);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(contentOf(calls[1]?.payload)).toBe(s.giftcodesSet(true, 2));
    expect(s.giftcodesSet(true, 2)).toContain('#gift-codes');
    expect(s.giftcodesSet(false, 1)).toBe(
      '✅ Gift codes off for 1 account(s): the bot will not redeem codes for them.',
    );
  });

  it('/account giftcodes says that redemption is not configured and changes nothing, without a sign key', async () => {
    const { router, accounts } = setup(false);
    const { interaction, calls } = fakeInteraction({
      kind: 'command',
      commandName: 'account',
      subcommand: 'giftcodes',
      options: { state: 'on' },
    });
    await router.dispatch(interaction);
    expect(accounts.setGiftcodes).not.toHaveBeenCalled();
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(contentOf(calls[1]?.payload)).toBe(
      "Automatic gift code redemption isn't configured on this installation: redeem your codes yourself in game.",
    );
  });

  it('/account add-farm opens the form as the first response', async () => {
    const { router } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'command',
      commandName: 'account',
      subcommand: 'add-farm',
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['showModal']);
    expect(JSON.stringify((calls[0]?.payload as ModalBuilder).toJSON())).toContain(
      '"custom_id":"members:farm-submit:v1"',
    );
  });

  it.each([
    ['rank', { rank: 'R3' }],
    ['transfer', { alliance: 'OAK' }],
    ['remove', {}],
  ])('/member %s on a user the bot never met says they are not a member', async (subcommand, extra) => {
    const { router, manage } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'command',
      commandName: 'member',
      subcommand,
      options: { user: { id: 'stranger' }, ...extra },
    });
    await router.dispatch(interaction);
    expect(contentOf(calls.at(-1)?.payload)).toBe(s.notAMember('<@stranger>'));
    expect(manage.changeRank).not.toHaveBeenCalled();
    expect(manage.transfer).not.toHaveBeenCalled();
    expect(manage.removeFromAlliance).not.toHaveBeenCalled();
  });
});

describe('the Diplomat role and bots', () => {
  /** /member diplomat on the real ManageService: the rule lives there, for the command and the panel. */
  function diplomatSetup() {
    const gw = new FakeGateway();
    gw.roles.set('diplomat-role', {
      id: 'diplomat-role',
      name: 'Diplomat',
      position: 2,
      managed: false,
      permissions: 0n,
    });
    gw.addMember('envoy', { displayName: 'Envoy' });
    gw.addMember('atlas', { displayName: 'Atlas', bot: true });
    const audit = { record: vi.fn(async () => undefined) };
    const manage = new ManageService({
      setup: { roleId: async () => 'diplomat-role' },
      gateway: () => gw,
      audit,
      // No registrations: the log row of a Diplomat who is no member has no alliance.
      repo: { get: async () => null },
      identities: fakeIdentities(),
    } as unknown as MembersDeps);
    const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
    const router = new InteractionRouter(logger);
    const r5: Actor = {
      identityId: testIdentity('r5'),
      discordUserId: 'r5',
      isAdmin: false,
      isModerator: false,
      allianceId: 2,
      level: 5,
    };
    const ctx = {
      router,
      actors: { fromInteraction: vi.fn(async () => r5) },
      identities: fakeIdentities(),
      alliances: { listActive: vi.fn(async () => []) },
    } as unknown as ModuleContext;
    registerManageHandlers(
      ctx,
      manage,
      { pending: vi.fn() } as unknown as ReviewService,
      vi.fn(async () => undefined),
    );
    const diplomat = async (user: string, action: 'add' | 'remove') => {
      const { interaction, calls } = fakeInteraction({
        kind: 'command',
        commandName: 'member',
        subcommand: 'diplomat',
        options: { user: { id: user }, action },
      });
      await router.dispatch(interaction);
      return contentOf(calls.at(-1)?.payload);
    };
    return { gw, audit, manage, r5, diplomat };
  }

  it("setDiplomat refuses a bot before touching its roles: Bots can't be Diplomats.", async () => {
    const { gw, audit, manage, r5 } = diplomatSetup();
    await expect(manage.setDiplomat(r5, 'atlas', true)).rejects.toThrow(s.diplomatBot);
    await expect(manage.setDiplomat(r5, 'atlas', false)).rejects.toThrow(s.diplomatBot);
    expect(gw.members.get('atlas')?.roleIds.size).toBe(0);
    expect(audit.record).not.toHaveBeenCalled();
    await manage.setDiplomat(r5, 'envoy', true);
    expect(gw.members.get('envoy')?.roleIds.has('diplomat-role')).toBe(true);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('/member diplomat answers the same refusal for a bot', async () => {
    const { gw, audit, diplomat } = diplomatSetup();
    expect(await diplomat('atlas', 'add')).toBe("Bots can't be Diplomats.");
    expect(gw.members.get('atlas')?.roleIds.size).toBe(0);
    expect(audit.record).not.toHaveBeenCalled();
    expect(await diplomat('envoy', 'add')).toBe(s.diplomatOn('<@envoy>'));
  });
});
