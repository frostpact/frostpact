import { describe, expect, it } from 'vitest';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { BridgeMessageRow } from '../../../src/modules/bridge/repo.ts';
import {
  decodeCursor,
  defaultSort,
  defaultView,
  encodeCursor,
  postExcerpt,
  postAbilities,
  postImage,
  sumCounts,
} from '../../../src/modules/portal/chat/forumList.ts';

describe('the counts of a forum in the Chat', () => {
  it('adds the unread messages and the mentions of its posts, and keeps the newest message', () => {
    expect(
      sumCounts([
        { unread: 2, mentions: 1, lastId: 10 },
        undefined,
        { unread: 3, mentions: 0, lastId: 42 },
        { unread: 0, mentions: 0, lastId: null },
      ]),
    ).toEqual({ unread: 5, mentions: 1, lastId: 42 });
  });

  it('is nothing for a forum whose posts have no messages', () => {
    expect(sumCounts([])).toEqual({ unread: 0, mentions: 0, lastId: null });
    expect(sumCounts([undefined])).toEqual({ unread: 0, mentions: 0, lastId: null });
  });
});

describe('the order and the pages of the posts of a forum', () => {
  it('writes and reads a cursor, and refuses one it did not write', () => {
    const at = new Date('2026-12-01T10:00:00.123Z');
    const cursor = encodeCursor(at, '1300000000000000001');
    expect(cursor).toBe(`${at.getTime()}.1300000000000000001`);
    expect(decodeCursor(cursor)).toEqual({ at, id: '1300000000000000001' });
    expect(decodeCursor('253402300799999.1')).toEqual({ at: new Date(253402300799999), id: '1' });
    for (const bad of [
      '',
      'abc',
      '1.',
      '.1',
      '1.2.3',
      '-1.2',
      `${'9'.repeat(16)}.1`,
      `1.${'1'.repeat(21)}`,
      // Past the year 9999 Postgres cannot read the date.
      '253402300800000.1',
    ]) {
      expect(decodeCursor(bad)).toBeNull();
    }
  });

  it('follows the order of the forum, else the activity; a media channel shows a gallery', () => {
    expect(defaultSort(null)).toBe('activity');
    expect(defaultSort({ sortOrder: null })).toBe('activity');
    expect(defaultSort({ sortOrder: 'created' })).toBe('created');
    expect(defaultView('forum', null)).toBe('list');
    expect(defaultView('forum', { layout: 'list' })).toBe('list');
    expect(defaultView('forum', { layout: 'gallery' })).toBe('gallery');
    expect(defaultView('media', { layout: null })).toBe('gallery');
  });
});

describe('the row of a post', () => {
  const NAMES = { users: { '200000000000000002': 'Vik' }, roles: {}, channels: {} };
  const attachment = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    name: `${id}.png`,
    size: 10,
    contentType: 'image/png',
    width: 1,
    height: 1,
    url: `https://cdn.discordapp.com/attachments/1/${id}/${id}.png`,
    description: null,
    ...over,
  });
  const card = (imageAttachment: string | null) => ({
    title: null,
    description: null,
    url: null,
    color: null,
    fields: [],
    footer: null,
    imageAttachment,
  });
  const first = (over: Record<string, unknown> = {}) =>
    ({ id: 7, content: '', attachments: [], embeds: [], ...over }) as Pick<
      BridgeMessageRow,
      'id' | 'content' | 'attachments' | 'embeds'
    >;

  it('shows about 150 characters of the first message, as plain text with the names', () => {
    expect(postExcerpt(first({ content: '**Rally** at the trap, <@200000000000000002>' }), NAMES)).toBe(
      'Rally at the trap, @Vik',
    );
    expect(postExcerpt(first({ content: 'x'.repeat(400) }), NAMES)).toHaveLength(150);
    expect(postExcerpt(undefined, NAMES)).toBe('');
  });

  it('shows the first picture of the first message, else the image of a card; never a file or a picture too big', () => {
    expect(
      postImage(
        first({ attachments: [attachment('1', { contentType: 'application/pdf' }), attachment('2')] }),
      ),
    ).toBe('/media/a/7/2');
    expect(postImage(first({ attachments: [attachment('1', { size: 26 * 1024 * 1024 })] }))).toBeNull();
    expect(
      postImage(
        first({ attachments: [attachment('1', { contentType: 'text/plain' })], embeds: [card('1')] }),
      ),
    ).toBe('/media/a/7/1');
    expect(postImage(first({ embeds: [card(null)] }))).toBeNull();
    expect(postImage(undefined)).toBeNull();
  });
});

describe('what a person may do to a post', () => {
  const sasha = { identityId: 'id-sasha' as IdentityId, discordUserId: null };
  const vik = { identityId: 'id-vik' as IdentityId, discordUserId: '200000000000000002' };
  const mine = { ownerIdentityId: 'id-sasha' as IdentityId, ownerDiscordId: null, locked: false };
  const vikPost = { ownerIdentityId: null, ownerDiscordId: '200000000000000002', locked: false };

  it('lets the author edit and close, by identity or by Discord, and a moderator everything', () => {
    expect(postAbilities(mine, sasha, { moderate: false }, false)).toEqual({
      author: true,
      edit: true,
      moderate: false,
    });
    expect(postAbilities(vikPost, vik, { moderate: false }, false)).toEqual({
      author: true,
      edit: true,
      moderate: false,
    });
    expect(postAbilities(vikPost, sasha, { moderate: false }, false)).toEqual({
      author: false,
      edit: false,
      moderate: false,
    });
    expect(postAbilities(vikPost, sasha, { moderate: true }, false)).toEqual({
      author: false,
      edit: true,
      moderate: true,
    });
  });

  it('leaves a locked post to the moderators, and nothing to a person in a timeout', () => {
    expect(postAbilities({ ...mine, locked: true }, sasha, { moderate: false }, false).edit).toBe(false);
    expect(postAbilities({ ...mine, locked: true }, sasha, { moderate: true }, false).edit).toBe(true);
    expect(postAbilities(mine, sasha, { moderate: true }, true)).toEqual({
      author: true,
      edit: false,
      moderate: false,
    });
  });
});
