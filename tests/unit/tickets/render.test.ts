import type { ModalBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import {
  applicationFlags,
  cardUpdate,
  inactivityReminder,
  notice,
  openingCard,
  ticketName,
  type CardView,
} from '../../../src/modules/tickets/render.ts';
import { ticketsStrings as s } from '../../../src/modules/tickets/strings.ts';
import type { ApplicationForm } from '../../../src/modules/tickets/types.ts';
import { acceptModal, openModal, panelButtons } from '../../../src/modules/tickets/ui.ts';
import { customIdsOf } from '../../fakes/payload.ts';

const OPENED = new Date('2026-12-01T10:00:00Z');
const ELM = { tag: 'ELM', kid: 1234 };
const PLAYER = {
  fid: '123456789',
  nickname: 'Frosty_Chief',
  furnaceLevel: 80,
  kid: 1234,
  allianceTag: 'ELM',
  allianceRank: 'R3',
};
const application = (over: Partial<ApplicationForm> = {}): ApplicationForm => ({
  type: 'application',
  fid: '123456789',
  furnaceLevel: 25,
  why: 'We **love** bears',
  discordName: 'Frosty',
  lookup: 'found',
  player: PLAYER,
  previouslyApproved: false,
  ...over,
});
const view = (form: CardView['ticket']['form'], alliance: CardView['alliance'] = ELM): CardView => ({
  ticket: { id: 42, type: form.type, createdAt: OPENED, form },
  alliance,
  author: '<@u1>',
  claimedBy: null,
  reported: null,
});
const embedOf = (payload: { embeds?: { toJSON(): unknown }[] }) =>
  payload.embeds?.[0]?.toJSON() as {
    title?: string;
    description?: string;
    fields?: { name: string; value: string }[];
  };
const modalIds = (modal: ModalBuilder) =>
  modal
    .toJSON()
    .components.map((c) => (c as unknown as { component: { custom_id: string } }).component.custom_id);

describe('ticket messages', () => {
  it('names the channel after the number and the type', () => {
    expect(ticketName({ id: 42, type: 'application' })).toBe('ticket-0042-application');
    expect(ticketName({ id: 12345, type: 'report' })).toBe('ticket-12345-report');
  });

  it('opens with the staff roles and the author pinged, the form data and the buttons', () => {
    const card = openingCard(view(application()), ['r4', 'r5'], ['u1']);
    expect(card.content).toBe(s.openNotice(['<@&r4>', '<@&r5>'], 'Application', '<@u1>'));
    expect(card.allowedMentions).toEqual({ roles: ['r4', 'r5'], users: ['u1'] });
    expect(customIdsOf(card)).toEqual([
      'tickets:claim:v1:42',
      'tickets:add:v1:42',
      'tickets:close:v1:42',
      'tickets:accept:v1:42',
    ]);
    const embed = embedOf(card);
    expect(embed.title).toBe('Ticket #0042 · Application · ELM');
    expect(embed.description).toBe(
      `${s.cardNoFlags}\n\n**Why do you want to join?**\nWe \\*\\*love\\*\\* bears`,
    );
    expect(embed.fields?.map((f) => [f.name, f.value])).toEqual([
      ['Author', '<@u1>'],
      ['Opened', `<t:${OPENED.getTime() / 1000}:f>`],
      ['Claimed by', '—'],
      ['Player ID', '123456789'],
      ['Nickname', 'Frosty\\_Chief'],
      ['Furnace', 'FC10'],
      ['State', '1234'],
      ['In game', 'ELM (R3)'],
    ]);
  });

  it('shows the warnings of the registration card on applications', () => {
    const other = application({
      player: { ...PLAYER, allianceTag: 'ZZZ', kid: 999 },
      previouslyApproved: true,
    });
    expect(applicationFlags(other, ELM)).toEqual([
      membersStrings.flagOtherAlliance('ZZZ'),
      membersStrings.flagOtherState(999, 1234),
      membersStrings.flagReturning,
    ]);
    const notFound = application({ lookup: 'not_found', player: null });
    expect(applicationFlags(notFound, ELM)).toEqual([membersStrings.flagManual]);
    expect(
      embedOf(openingCard(view(notFound), ['r4'], ['u1'])).fields?.find((f) => f.name === 'Furnace')?.value,
    ).toBe('F25');
    const unavailable = application({ lookup: 'unavailable', player: null });
    expect(applicationFlags(unavailable, ELM)).toEqual([s.flagLookupUnavailable]);
  });

  it('shows support, diplomacy and report forms, with Admins pinged when no role sees them', () => {
    const support = openingCard(
      view({ type: 'support', topic: 'Nick', description: 'Wrong *name*' }, null),
      ['admin'],
      ['u1'],
    );
    expect(embedOf(support).title).toBe('Ticket #0042 · Member support');
    expect(embedOf(support).description).toBe('**Description**\nWrong \\*name\\*');
    expect(support.allowedMentions).toEqual({ roles: ['admin'], users: ['u1'] });
    expect(customIdsOf(support)).not.toContain('tickets:accept:v1:42');
    const report = openingCard(
      view({ type: 'report', reportedUserId: 'u9', what: 'Spam' }, null),
      ['admin'],
      ['u1'],
    );
    expect(embedOf(report).fields?.at(-1)).toEqual({ name: 'Reported user', value: '<@u9>' });
    const portalReport = openingCard(
      {
        ...view({ type: 'report', reportedUserId: '', reportedIdentityId: 'x', what: 'Spam' }, null),
        reported: 'Olga (portal)',
      },
      ['admin'],
      [],
    );
    expect(embedOf(portalReport).fields?.at(-1)).toEqual({ name: 'Reported user', value: 'Olga (portal)' });
    const diplomacy = embedOf(
      openingCard(
        view({ type: 'diplomacy', allianceState: 'ABC 1234', topic: 'NAP', message: 'Hi' }, null),
        ['r5'],
        ['u1'],
      ),
    );
    expect(diplomacy.fields?.slice(3).map((f) => f.name)).toEqual(['Your alliance & state', 'Topic']);
  });

  it('says at the top of the card of a report on a Moderator that only the Admins handle it', () => {
    const onModerator = view(
      { type: 'report', reportedUserId: 'mod1', what: 'Rude', reportedModerator: true },
      null,
    );
    expect(embedOf(openingCard(onModerator, ['admin'], ['u1'])).description).toBe(
      '🔒 Only Admins handle this report: the reported user is a Moderator.\n\n**What happened?**\nRude',
    );
    // The card keeps it after a Claim.
    expect(embedOf(cardUpdate(onModerator)).description).toBe(
      `${s.adminOnlyReport}\n\n**What happened?**\nRude`,
    );
    const onMember = view({ type: 'report', reportedUserId: 'u9', what: 'Spam' }, null);
    expect(embedOf(openingCard(onMember, ['mods', 'admin'], ['u1'])).description).toBe(
      '**What happened?**\nSpam',
    );
  });

  it('updates the card on Claim without pinging again', () => {
    const v = view({ type: 'support', topic: 'Nick', description: 'x' });
    const update = cardUpdate({ ...v, claimedBy: '<@r4>' });
    expect(update.content).toBeUndefined();
    expect(update.allowedMentions).toEqual({ parse: [] });
    expect(embedOf(update).fields?.find((f) => f.name === 'Claimed by')?.value).toBe('<@r4>');
  });

  it('reminds the claimer, or the staff roles, and pings only them', () => {
    expect(inactivityReminder({ who: '<@r4>', users: ['r4'] }, ['role-1'])).toEqual({
      content: s.inactivityReminder(['<@r4>']),
      allowedMentions: { users: ['r4'] },
    });
    expect(inactivityReminder(null, ['role-1', 'role-2'])).toEqual({
      content: s.inactivityReminder(['<@&role-1>', '<@&role-2>']),
      allowedMentions: { roles: ['role-1', 'role-2'] },
    });
    // Who claimed has no Discord: they are named, nobody is pinged.
    expect(inactivityReminder({ who: 'Snowy (portal)', users: [] }, ['role-1'])).toEqual({
      content: s.inactivityReminder(['Snowy (portal)']),
      allowedMentions: { users: [] },
    });
    expect(notice('hi')).toEqual({ content: 'hi', allowedMentions: { parse: [] } });
    expect(notice('hi', ['u2'])).toEqual({ content: 'hi', allowedMentions: { users: ['u2'] } });
  });

  it('names an author without Discord on the card and pings nobody for them', () => {
    const portal: CardView = {
      ...view({ type: 'support', topic: 'Nick', description: 'x' }),
      author: 'Snowy (portal)',
    };
    const card = openingCard(portal, ['admin'], []);
    expect(card.content).toBe(s.openNotice(['<@&admin>'], 'Member support', 'Snowy (portal)'));
    expect(card.allowedMentions).toEqual({ roles: ['admin'], users: [] });
    expect(embedOf(card).fields?.find((f) => f.name === 'Author')?.value).toBe('Snowy (portal)');
  });

  it('builds the panel buttons and the forms', () => {
    expect(panelButtons().map((b) => (b.toJSON() as { custom_id: string }).custom_id)).toEqual([
      'tickets:open:v1:application',
      'tickets:open:v1:support',
      'tickets:open:v1:diplomacy',
      'tickets:open:v1:report',
    ]);
    const alliances = [
      { id: 3, tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 1234, status: 'active' },
    ] as const;
    expect(modalIds(openModal('application', alliances))).toEqual(['alliance', 'fid', 'furnace', 'why']);
    expect(modalIds(openModal('support', []))).toEqual(['topic', 'description']);
    expect(modalIds(openModal('diplomacy', []))).toEqual(['allianceState', 'topic', 'message']);
    expect(modalIds(openModal('report', []))).toEqual(['reported', 'what']);
    expect(modalIds(acceptModal(42, { ranks: ['R1', 'R2'], suggested: 'R1', nickname: null }))).toEqual([
      'rank',
    ]);
    const manual = acceptModal(42, { ranks: ['R1'], suggested: 'R1', nickname: 'Frosty' });
    expect(modalIds(manual)).toEqual(['rank', 'nickname']);
    expect(manual.toJSON().custom_id).toBe('tickets:accept-submit:v1:42');
  });
});
