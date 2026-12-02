import { PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import {
  channelAccess,
  loadTemplate,
  parseTemplate,
  rolePermissions,
  type ResolvedAccess,
} from '../../../src/modules/structure/template.ts';

const base = () => ({
  version: 1,
  roles: [{ key: 'guest', name: 'Guest' }],
  allianceRoles: { member: '{TAG}', r4: '{TAG} R4', r5: '{TAG} R5' },
  categories: [
    { key: 'info', name: 'Info', view: ['everyone'], channels: [{ key: 'news', name: 'news' }] as unknown[] },
  ] as Record<string, unknown>[],
  allianceCategory: {
    key: 'alliance',
    name: '{TAG}',
    view: ['own-members'],
    send: ['own-members'],
    channels: [] as unknown[],
  },
});
const parse = (t: unknown) => parseTemplate(stringify(t));

describe('server template', () => {
  it('loads the template shipped in config/', () => {
    const t = loadTemplate('config');
    expect(t.roles.map((r) => r.key)).toEqual(['diplomat', 'guest', 'moderator']);
    expect(t.categories.map((c) => c.key)).toEqual([
      'start-here',
      'community',
      'diplomacy',
      'support',
      'tickets',
      'leadership',
      'admin',
      'war-room',
      'archive',
    ]);
    expect(t.allianceCategory.channels.map((c) => c.key)).toEqual([
      'announcements',
      'chat',
      'events',
      'war-room',
      'staff',
      'voice',
    ]);
  });

  it('makes #suggestions a forum where members reply but only the bot creates posts', () => {
    const community = loadTemplate('config').categories.find((c) => c.key === 'community');
    expect(community?.channels.map((c) => c.key)).toEqual([
      'announcements',
      'general',
      'events',
      'gift-codes',
      'suggestions',
      'general-voice',
    ]);
    expect(community?.channels.find((c) => c.key === 'suggestions')).toEqual({
      key: 'suggestions',
      name: 'suggestions',
      type: 'forum',
      send: [],
      reply: ['members', 'r4', 'r5', 'moderator'],
      panel: 'suggestions',
      tags: ['Open', 'Under review', 'Accepted', 'Rejected', 'Done'],
      allianceTags: true,
    });
  });

  it('makes #gift-codes read-only for the members, with the gift code panel', () => {
    const community = loadTemplate('config').categories.find((c) => c.key === 'community');
    const giftCodes = community?.channels.find((c) => c.key === 'gift-codes');
    expect(giftCodes).toEqual({
      key: 'gift-codes',
      name: 'gift-codes',
      type: 'text',
      send: [],
      panel: 'giftcodes',
    });
    if (!community || !giftCodes) throw new Error('no #gift-codes');
    expect(channelAccess(community, giftCodes)).toMatchObject({
      view: ['members', 'r4', 'r5', 'moderator'],
      send: [],
      manage: [],
    });
  });

  it('opens SUPPORT read-only to members, Guests and Diplomats, and hides TICKETS', () => {
    const t = loadTemplate('config');
    const byKey = (key: string) => t.categories.find((c) => c.key === key);
    expect(byKey('support')).toMatchObject({
      view: ['guest', 'diplomat', 'members', 'r4', 'r5', 'moderator'],
      send: [],
      channels: [{ key: 'open-a-ticket', name: 'open-a-ticket', panel: 'tickets' }],
    });
    expect(byKey('tickets')).toMatchObject({ view: [], send: [], channels: [] });
    expect(byKey('leadership')?.channels.map((c) => c.key)).toEqual(['leadership', 'ticket-logs']);
  });

  it('gives the Moderator its permissions, what others see but ADMIN, and writing where every viewer writes', () => {
    const t = loadTemplate('config');
    expect(t.roles.find((r) => r.key === 'moderator')).toEqual({
      key: 'moderator',
      name: 'Moderator',
      permissions: ['KickMembers', 'ModerateMembers', 'ManageMessages', 'ManageThreads'],
    });
    // V sees, S writes, R replies in the posts; everyone counts as the Moderator too. Never in manage.
    const row = (where: string, a: ResolvedAccess) => {
      const has = (list: readonly string[]) => list.includes('moderator') || list.includes('everyone');
      expect(a.manage).not.toContain('moderator');
      return `${where}: ${has(a.view) ? 'V' : '-'}${has(a.send) ? 'S' : ''}${has(a.reply ?? []) ? 'R' : ''}`;
    };
    const rows = [...t.categories, t.allianceCategory].flatMap((c) => [
      row(c.key, c),
      ...c.channels.map((ch) => row(`${c.key}/${ch.key}`, channelAccess(c, ch))),
    ]);
    expect(rows).toEqual([
      'start-here: V',
      'start-here/welcome: V',
      'start-here/rules: V',
      'start-here/donations: V',
      'start-here/supporters: V',
      'community: VS',
      'community/announcements: V',
      'community/general: VS',
      'community/events: V',
      'community/gift-codes: V',
      'community/suggestions: VR',
      'community/general-voice: VS',
      'diplomacy: VS',
      'diplomacy/visitors: VS',
      'diplomacy/diplomacy: VS',
      'support: V',
      'support/open-a-ticket: V',
      'tickets: -',
      'leadership: VS',
      'leadership/leadership: VS',
      'leadership/ticket-logs: VS',
      'admin: -',
      'admin/bot-log: -',
      'war-room: -',
      'archive: V',
      'alliance: VS',
      'alliance/announcements: V',
      'alliance/chat: VS',
      'alliance/events: V',
      'alliance/war-room: VS',
      'alliance/staff: VS',
      'alliance/voice: VS',
    ]);
  });

  it('lets a channel override only the fields it declares', () => {
    const t = loadTemplate('config');
    const community = t.categories.find((c) => c.key === 'community');
    const announcements = community?.channels.find((c) => c.key === 'announcements');
    if (!community || !announcements) throw new Error('fixture missing');
    expect(channelAccess(community, announcements)).toEqual({
      view: ['members', 'r4', 'r5', 'moderator'],
      send: ['r5'],
      manage: [],
      reply: [],
    });
  });

  it('reads forum channels with who replies in the posts and the tags of the posts', () => {
    const t = base();
    t.categories[0] = {
      ...t.categories[0],
      channels: [
        {
          key: 'ideas',
          name: 'ideas',
          type: 'forum',
          send: [],
          reply: ['everyone'],
          tags: ['Open', 'Done'],
          allianceTags: true,
        },
      ],
    };
    const [category] = parse(t).categories;
    const [forum] = category?.channels ?? [];
    if (!category || !forum) throw new Error('fixture missing');
    expect(forum).toMatchObject({ type: 'forum', tags: ['Open', 'Done'], allianceTags: true });
    expect(channelAccess(category, forum)).toEqual({
      view: ['everyone'],
      send: [],
      manage: [],
      reply: ['everyone'],
    });
  });

  it('rejects forum fields on other channels, replies without view and repeated tags', () => {
    const withChannel = (channel: Record<string, unknown>) => {
      const t = base();
      t.categories[0] = { ...t.categories[0], channels: [{ key: 'ideas', name: 'ideas', ...channel }] };
      return t;
    };
    expect(() => parse(withChannel({ reply: ['everyone'] }))).toThrow(/only for forum channels/);
    expect(() => parse(withChannel({ type: 'voice', name: 'Ideas', tags: ['Open'] }))).toThrow(
      /only for forum channels/,
    );
    expect(() => parse(withChannel({ type: 'forum', view: [], reply: ['guest'] }))).toThrow(
      /"guest" can reply but not view/,
    );
    expect(() => parse(withChannel({ type: 'forum', tags: ['Open', 'Open'] }))).toThrow(
      /duplicate tag of channel ideas key "Open"/,
    );
    expect(() => parse(withChannel({ type: 'forum', name: 'Ideas' }))).toThrow(/text channel names/);
  });

  it('reads the server permissions the bot gives a role, and rejects unknown ones', () => {
    const t = {
      ...base(),
      roles: [
        { key: 'guest', name: 'Guest' },
        { key: 'helper', name: 'Helper', permissions: ['ManageMessages', 'KickMembers'] },
      ],
    };
    const [guest, helper] = parse(t).roles;
    if (!guest || !helper) throw new Error('fixture missing');
    expect(rolePermissions(guest)).toBeNull();
    expect(rolePermissions(helper)).toBe(P.ManageMessages | P.KickMembers);
    expect(rolePermissions({ ...helper, permissions: [] })).toBe(0n);
    expect(() => parse({ ...t, roles: [{ key: 'guest', name: 'Guest', permissions: ['Fly'] }] })).toThrow(
      /Invalid server template: roles\.0\.permissions\.0/,
    );
  });

  it('rejects own-* principals outside the alliance category', () => {
    const t = base();
    t.categories[0] = { ...t.categories[0], view: ['own-members'] };
    expect(() => parse(t)).toThrow(/only allowed in allianceCategory/);
  });

  it('rejects principals that can send without viewing', () => {
    const t = base();
    t.categories[0] = { ...t.categories[0], send: ['guest'] };
    expect(() => parse(t)).toThrow(/"guest" can send but not view/);
  });

  it('rejects duplicate channel keys across categories', () => {
    const t = base();
    t.categories.push({ key: 'more', name: 'More', channels: [{ key: 'news', name: 'news-2' }] });
    expect(() => parse(t)).toThrow(/duplicate channel key "news"/);
  });

  it('rejects unknown fields', () => {
    const t = base();
    t.categories[0] = { ...t.categories[0], colour: 'red' };
    expect(() => parse(t)).toThrow(/Invalid server template/);
  });

  it('rejects upper-case text channel names', () => {
    const t = base();
    t.categories[0] = { ...t.categories[0], channels: [{ key: 'news', name: 'News' }] };
    expect(() => parse(t)).toThrow(/text channel names/);
  });

  it('rejects role principals that are not defined in roles', () => {
    const t = base();
    t.categories[0] = { ...t.categories[0], view: ['diplomat'] };
    expect(() => parse(t)).toThrow(/role "diplomat" is not defined/);
    t.categories[0] = { ...t.categories[0], view: ['moderator'] };
    expect(() => parse(t)).toThrow(/role "moderator" is not defined/);
  });
});
