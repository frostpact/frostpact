import { describe, expect, it } from 'vitest';
import { profileEmbed, reviewCard, type ReviewView } from '../../../src/modules/members/cards.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import type { AccountData, ProfileData } from '../../../src/modules/members/types.ts';
import { manualDetailsModal } from '../../../src/modules/members/ui.ts';
import { customIdsOf } from '../../fakes/payload.ts';
import { testIdentity } from '../../helpers/people.ts';

const account: AccountData = {
  fid: '123456789',
  nickname: 'FrostyChief',
  furnaceLevel: 80,
  kid: 5678,
  ingameAllianceTag: 'ELM',
  ingameRank: 'R3',
  dataSource: 'whiteoutstats',
};

const view = (over: Partial<ReviewView> = {}): ReviewView => ({
  identityId: testIdentity('u1'),
  who: '<@u1>',
  alliance: { tag: 'ELM', kid: 5678 },
  account,
  previouslyApproved: false,
  portal: false,
  r4RoleId: 'r4',
  ...over,
});

describe('reviewCard', () => {
  it('pings the R4 role and offers Approve and Reject on an open card', () => {
    const card = reviewCard(view());
    expect(card.content).toBe(`<@&r4> ${s.cardContent('<@u1>')}`);
    expect(card.allowedMentions).toEqual({ roles: ['r4'] });
    expect(customIdsOf(card)).toEqual([
      `members:approve:v1:${testIdentity('u1')}`,
      `members:reject:v1:${testIdentity('u1')}`,
    ]);
    const embed = card.embeds?.[0]?.toJSON();
    expect(embed?.title).toBe(s.cardTitle('ELM'));
    expect(embed?.description).toBe(s.cardNoFlags);
    expect(embed?.color).toBe(0xf1c40f);
    expect(embed?.fields?.map((f) => f.value)).toEqual([
      '<@u1>',
      '123456789',
      'FrostyChief',
      'FC10',
      '5678',
      s.inGame('ELM', 'R3'),
    ]);
    const noRole = reviewCard(view({ r4RoleId: null }));
    expect(noRole.content).toBe(s.cardContent('<@u1>'));
    expect(noRole.allowedMentions).toEqual({ roles: [] });
  });

  it('shows a person without Discord by nickname, with no mention', () => {
    const card = reviewCard(view({ who: 'Ana (portal)' }));
    expect(card.content).toBe(`<@&r4> ${s.cardContent('Ana (portal)')}`);
    expect(card.embeds?.[0]?.toJSON().fields?.[0]?.value).toBe('Ana (portal)');
    expect(card.allowedMentions).toEqual({ roles: ['r4'] });
  });

  it('lists the warnings for the staff', () => {
    const manual = {
      ...account,
      dataSource: 'manual' as const,
      kid: null,
      ingameAllianceTag: null,
      ingameRank: null,
    };
    const embed = reviewCard(view({ previouslyApproved: true, account: manual })).embeds?.[0]?.toJSON();
    expect(embed?.description).toBe([s.flagManual, s.flagReturning].join('\n'));
    expect(embed?.fields?.[4]?.value).toBe('?');
    expect(embed?.fields?.at(-1)?.value).toBe(s.inGameUnknown);
  });

  it('escapes markdown and masked links in user text', () => {
    const evil = { ...account, nickname: '[x](https://evil.example)' };
    const open = reviewCard(view({ account: evil })).embeds?.[0]?.toJSON();
    const nick = open?.fields?.find((f) => f.name === 'Nickname')?.value ?? '';
    expect(nick).toContain('\\[x]');
    expect(nick).not.toMatch(/(?<!\\)\[x\]\(/);
    const closed = reviewCard(view(), {
      kind: 'rejected',
      by: 'r4',
      reason: '[y](https://evil.example)',
      notes: [],
    }).embeds?.[0]?.toJSON();
    const result = closed?.fields?.find((f) => f.name === 'Result')?.value ?? '';
    expect(result).toContain('\\[y]');
    expect(result).not.toMatch(/(?<!\\)\[y\]\(/);
  });

  it('closes the card after a decision, with the notes', () => {
    const approved = reviewCard(view(), { kind: 'approved', by: '<@r5>', rank: 'R4', notes: ['ℹ️ note'] });
    expect(customIdsOf(approved)).toEqual([]);
    expect(approved.content).toBe(s.cardClosed('<@u1>'));
    expect(approved.allowedMentions).toEqual({ parse: [] });
    const a = approved.embeds?.[0]?.toJSON();
    expect(a?.color).toBe(0x2ecc71);
    expect(a?.fields?.at(-1)).toEqual({ name: 'Result', value: `${s.cardApproved('<@r5>', 'R4')}\nℹ️ note` });
    const rejected = reviewCard(view(), { kind: 'rejected', by: '<@r4>', reason: 'Not in ELM', notes: [] });
    const r = rejected.embeds?.[0]?.toJSON();
    expect(r?.color).toBe(0xe74c3c);
    expect(r?.fields?.at(-1)?.value).toBe(s.cardRejected('<@r4>', 'Not in ELM'));
  });
});

describe('profileEmbed', () => {
  it('shows alliance, rank, main and farm accounts, then the sections of the other modules', () => {
    const data: ProfileData = {
      identityId: testIdentity('u1'),
      allianceTag: 'ELM',
      member: {
        identityId: testIdentity('u1'),
        discordUserId: 'u1',
        allianceId: 1,
        rank: 'R2',
        status: 'approved',
        reviewMessageId: null,
        requestedAt: new Date(0),
        approvedBy: testIdentity('x'),
        approvedAt: new Date(0),
        rejectedReason: null,
        rejectedAt: null,
        previouslyApproved: false,
      },
      accounts: [
        {
          ...account,
          identityId: testIdentity('u1'),
          kind: 'main',
          allianceMismatchDays: 0,
          lastSyncedAt: null,
          giftcodesEnabled: true,
        },
        {
          ...account,
          fid: '200000001',
          nickname: 'Farm',
          identityId: testIdentity('u1'),
          kind: 'farm',
          allianceMismatchDays: 0,
          lastSyncedAt: null,
          giftcodesEnabled: false,
        },
      ],
      sections: [{ name: 'Gift codes (last 5)', value: 'ELM2026 · ✅ 1' }],
    };
    const embed = profileEmbed(data, '<@u1>').toJSON();
    expect(embed.description).toBe('<@u1>');
    expect(embed.fields).toEqual([
      { name: 'Alliance', value: 'ELM', inline: true },
      { name: 'Rank', value: 'R2', inline: true },
      { name: 'Status', value: s.statusLabel.approved, inline: true },
      { name: 'Main account', value: s.accountLine('FrostyChief', '123456789', 'FC10', 5678, true) },
      { name: 'Farm accounts (1)', value: s.farmLine('Farm', '200000001', 5678, false) },
      { name: 'Gift codes (last 5)', value: 'ELM2026 · ✅ 1' },
    ]);
  });
});

describe('manualDetailsModal', () => {
  it('asks for the nickname and then the furnace level or the state', () => {
    const main = JSON.stringify(manualDetailsModal('members:x:v1', 'Your details', 'furnace').toJSON());
    expect(main).toContain('"custom_id":"members:x:v1"');
    expect(main).toContain('"custom_id":"nickname"');
    expect(main).toContain('"custom_id":"furnace"');
    const farm = JSON.stringify(manualDetailsModal('members:y:v1', 'Farm', 'state').toJSON());
    expect(farm).toContain('"custom_id":"state"');
    expect(farm).not.toContain('"custom_id":"furnace"');
  });
});

describe('reconcileReport', () => {
  it('stays under the Discord message limit and counts what it leaves out', () => {
    const id = '1234567890123456789';
    const lines = Array.from({ length: 25 }, () => s.reconcileLine(`<@${id}>`, [id], [id]));
    const report = s.reconcileReport(lines);
    expect(report.length).toBeLessThan(2000);
    expect(report.endsWith('…and 5 more')).toBe(true);
  });
});
