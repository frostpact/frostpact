import { afterEach, describe, expect, it } from 'vitest';
import type { InfiniteData } from '@tanstack/react-query';
import type { ChatMessageEvent, PortalMessage } from '@api/portal';
import {
  canDeleteMessage,
  canEditMessage,
  flatten,
  forgetDeleted,
  groupRuns,
  isVisibleTo,
  mentionsMe,
  noteDeleted,
  removeMessage,
  replaceMessage,
  serializeMentions,
  setReactions,
  textLimit,
  unreadLabel,
  addMessage,
  upsertMessage,
  type ChatPage,
} from '@portal/lib/chatModel';

const ME = 'me-uuid';
const NO_NAMES = { users: {}, roles: {}, channels: {} };

function msg(id: string, extra: Partial<PortalMessage> = {}): PortalMessage {
  return {
    id,
    channelId: '31',
    author: { id: 'other', name: 'Other', kind: 'discord', discord: true },
    content: `m${id}`,
    replyTo: null,
    embeds: [],
    attachments: [],
    reactions: [],
    mentioned: [],
    viaPortal: false,
    status: 'sent',
    createdAt: '2026-11-27T10:00:00.000Z',
    editedAt: null,
    eventOccurrenceId: null,
    forwarded: false,
    ...extra,
  };
}
const event = (message: PortalMessage, names = NO_NAMES): ChatMessageEvent => ({ message, names });
const data = (...pages: PortalMessage[][]): InfiniteData<ChatPage, string | null> => ({
  pages: pages.map((messages, i) => ({ messages, names: NO_NAMES, hasMore: i < pages.length - 1 })),
  pageParams: pages.map((_, i) => (i === 0 ? null : 'x')),
});
const ids = (d: InfiniteData<ChatPage, string | null> | undefined) =>
  d?.pages.map((p) => p.messages.map((m) => m.id));

describe('addMessage', () => {
  it('leaves a message the stream already brought, whatever its state', () => {
    const own = { author: { id: ME, name: 'Me', kind: 'portal' as const, discord: false }, viaPortal: true };
    for (const status of ['sent', 'failed'] as const) {
      const old = data([msg('2', { ...own, status })]);
      expect(addMessage(old, event(msg('2', { ...own, status: 'sending' })), ME)).toBe(old);
    }
  });

  it('adds the message of the answer when the stream has not', () => {
    const old = data([msg('1')]);
    expect(ids(addMessage(old, event(msg('2')), ME))).toEqual([['1', '2']]);
  });
});

describe('addMessage after a delete of the stream', () => {
  afterEach(() => forgetDeleted());
  const own = { author: { id: ME, name: 'Me', kind: 'portal' as const, discord: false }, viaPortal: true };

  it('leaves out a message the stream deleted a moment before', () => {
    noteDeleted('2', 1_000);
    const old = data([msg('1')]);
    expect(addMessage(old, event(msg('2', { ...own, status: 'sending' })), ME, 2_000)).toBe(old);
  });

  it('forgets the delete after a minute', () => {
    noteDeleted('2', 1_000);
    expect(ids(addMessage(data([msg('1')]), event(msg('2')), ME, 62_000))).toEqual([['1', '2']]);
  });
});

describe('upsertMessage', () => {
  it('does nothing while nothing is loaded', () => {
    expect(upsertMessage(undefined, event(msg('5')), ME)).toBeUndefined();
  });

  it('adds a new message at the end of the newest page', () => {
    expect(ids(upsertMessage(data([msg('1'), msg('2')], [msg('0')]), event(msg('3')), ME))).toEqual([
      ['1', '2', '3'],
      ['0'],
    ]);
  });

  it('replaces the same id: a sending message becomes sent', () => {
    const old = data([msg('1'), msg('2', { status: 'sending' })]);
    const next = upsertMessage(old, event(msg('2', { status: 'sent', content: 'done' })), ME);
    expect(next?.pages[0]?.messages[1]).toMatchObject({ id: '2', status: 'sent', content: 'done' });
    expect(next?.pages[0]?.messages).toHaveLength(2);
  });

  it('never takes a sent message back to sending (the answer of the POST can come after the stream)', () => {
    const old = data([msg('1'), msg('2', { status: 'sent', content: 'done' })]);
    const next = upsertMessage(old, event(msg('2', { status: 'sending' })), ME);
    expect(next).toBe(old);
    expect(replaceMessage(old, event(msg('2', { status: 'sending' })), ME)).toBe(old);
  });

  it('lets a failed message become sending again (Retry)', () => {
    const own = { author: { id: ME, name: 'Me', kind: 'portal' as const, discord: false }, viaPortal: true };
    const old = data([msg('2', { ...own, status: 'failed' })]);
    const next = upsertMessage(old, event(msg('2', { ...own, status: 'sending' })), ME);
    expect(next?.pages[0]?.messages[0]).toMatchObject({ status: 'sending' });
  });

  it('puts an older message in id order inside the newest page, comparing ids as numbers', () => {
    expect(ids(upsertMessage(data([msg('2'), msg('9'), msg('10')]), event(msg('5')), ME))).toEqual([
      ['2', '5', '9', '10'],
    ]);
  });

  it('merges the names and ignores a message the person must not see', () => {
    const names = { users: { u1: 'Ana' }, roles: {}, channels: {} };
    expect(upsertMessage(data([msg('1')]), event(msg('2'), names), ME)?.pages[0]?.names.users).toEqual({
      u1: 'Ana',
    });
    const old = data([msg('1')]);
    const failedOfOther = msg('2', { status: 'failed' });
    expect(upsertMessage(old, event(failedOfOther), ME)).toBe(old);
  });
});

describe('pages that do not reach back', () => {
  const partial = (...pages: PortalMessage[][]) => {
    const d = data(...pages);
    d.pages.at(-1)!.hasMore = true;
    return d;
  };

  it('ignores a new message older than the oldest of the newest page when older ones exist', () => {
    const old = partial([msg('10'), msg('1000'), msg('1001')]);
    expect(upsertMessage(old, event(msg('3')), ME)).toBe(old);
    expect(ids(upsertMessage(old, event(msg('1002')), ME))).toEqual([['10', '1000', '1001', '1002']]);
  });

  it('never shows an id twice with several pages', () => {
    const old = partial([msg('20'), msg('21')], [msg('10'), msg('11')]);
    const next = upsertMessage(old, event(msg('11', { content: 'x' })), ME);
    expect(ids(next)).toEqual([
      ['20', '21'],
      ['10', '11'],
    ]);
    expect(upsertMessage(old, event(msg('12')), ME)).toBe(old);
  });

  it('adds an older message when the last page reaches back to the start', () => {
    expect(ids(upsertMessage(data([msg('10'), msg('11')]), event(msg('3')), ME))).toEqual([
      ['3', '10', '11'],
    ]);
  });

  it('replaceMessage only replaces what is loaded', () => {
    const old = partial([msg('10'), msg('11')]);
    expect(replaceMessage(old, event(msg('3')), ME)).toBe(old);
    expect(
      replaceMessage(old, event(msg('11', { content: 'edited' })), ME)?.pages[0]?.messages[1]?.content,
    ).toBe('edited');
    expect(replaceMessage(undefined, event(msg('3')), ME)).toBeUndefined();
  });
});

describe('removeMessage and setReactions', () => {
  it('removes a message from any page', () => {
    expect(ids(removeMessage(data([msg('3')], [msg('1'), msg('2')]), { channelId: '31', id: '2' }))).toEqual([
      ['3'],
      ['1'],
    ]);
    expect(removeMessage(undefined, { channelId: '31', id: '2' })).toBeUndefined();
  });

  it('replaces the reactions of one message', () => {
    const reactions = [{ emoji: { id: null, name: '👍', url: null }, count: 2 }];
    const next = setReactions(data([msg('1'), msg('2')]), { channelId: '31', id: '2', reactions });
    expect(next?.pages[0]?.messages.map((m) => m.reactions.length)).toEqual([0, 1]);
    expect(setReactions(undefined, { channelId: '31', id: '2', reactions })).toBeUndefined();
  });
});

describe('flatten', () => {
  it('gives the messages from the oldest and the names merged', () => {
    const d = data([msg('3'), msg('4')], [msg('1'), msg('2')]);
    d.pages[0]!.names = { users: { a: 'A' }, roles: {}, channels: {} };
    d.pages[1]!.names = { users: { b: 'B' }, roles: { r: 'R' }, channels: {} };
    const flat = flatten(d);
    expect(flat.messages.map((m) => m.id)).toEqual(['1', '2', '3', '4']);
    expect(flat.names).toEqual({ users: { a: 'A', b: 'B' }, roles: { r: 'R' }, channels: {} });
    expect(flatten(undefined).messages).toEqual([]);
  });
});

describe('isVisibleTo', () => {
  it('shows a sent message to anyone and a failed or sending one only to its author', () => {
    expect(isVisibleTo(msg('1'), ME)).toBe(true);
    const mine = { id: ME, name: 'Me', kind: 'portal', discord: false } as const;
    expect(isVisibleTo(msg('1', { status: 'failed', author: mine }), ME)).toBe(true);
    expect(isVisibleTo(msg('1', { status: 'sending', author: mine }), ME)).toBe(true);
    expect(isVisibleTo(msg('1', { status: 'failed' }), ME)).toBe(false);
    expect(isVisibleTo(msg('1', { status: 'sending', author: { ...mine, id: null } }), ME)).toBe(false);
  });
});

describe('groupRuns', () => {
  const at = (iso: string, extra: Partial<PortalMessage> = {}) => msg('1', { createdAt: iso, ...extra });
  it('compacts the second message of the same author within 5 minutes', () => {
    const runs = groupRuns([at('2026-11-27T10:00:00Z'), at('2026-11-27T10:02:00Z')]);
    expect(runs.map((r) => r.compact)).toEqual([false, true]);
  });

  it('does not compact after 6 minutes or with another author in between', () => {
    expect(groupRuns([at('2026-11-27T10:00:00Z'), at('2026-11-27T10:06:00Z')]).map((r) => r.compact)).toEqual(
      [false, false],
    );
    const bob = { id: 'bob', name: 'Bob', kind: 'discord', discord: true } as const;
    expect(
      groupRuns([
        at('2026-11-27T10:00:00Z'),
        at('2026-11-27T10:01:00Z', { author: bob }),
        at('2026-11-27T10:02:00Z'),
      ]).map((r) => r.compact),
    ).toEqual([false, false, false]);
  });

  it('marks a new day, and never compacts across it', () => {
    const runs = groupRuns([
      at('2026-11-27T10:00:00Z'),
      at('2026-11-27T11:00:00Z'),
      at('2026-11-28T10:00:00Z'),
    ]);
    expect(runs.map((r) => r.newDay)).toEqual([true, false, true]);
    expect(runs[2]?.compact).toBe(false);
  });

  it('does not compact a reply', () => {
    const reply = at('2026-11-27T10:01:00Z', { replyTo: { id: '0', author: 'A', excerpt: 'x' } });
    expect(groupRuns([at('2026-11-27T10:00:00Z'), reply]).map((r) => r.compact)).toEqual([false, false]);
  });
});

describe('serializeMentions', () => {
  const chosen = [
    { label: 'Mi', token: '<@100000000000000001>' },
    { label: 'Mirek', token: '<portal:abc>' },
  ];
  it('replaces the longest name first and never inside a word', () => {
    expect(serializeMentions('ciao @Mi e @Mirek', chosen)).toBe('ciao <@100000000000000001> e <portal:abc>');
    expect(serializeMentions('@Mirekk e @Mi.', chosen)).toBe('@Mirekk e <@100000000000000001>.');
  });
  it('needs a boundary on the left too', () => {
    expect(serializeMentions('mail@Mi and (@Mi)', chosen)).toBe('mail@Mi and (<@100000000000000001>)');
  });
  it('gives two people with the same name their own tokens in order, and one person twice the same token', () => {
    const twins = [
      { label: 'Ana', token: '<@1>' },
      { label: 'Ana', token: '<portal:2>' },
    ];
    expect(serializeMentions('@Ana and @Ana', twins)).toBe('<@1> and <portal:2>');
    expect(serializeMentions('@Ana and @Ana', [twins[0]!, twins[0]!])).toBe('<@1> and <@1>');
  });
  it('treats the symbols of a name as text', () => {
    expect(serializeMentions('hi @A.B(c)', [{ label: 'A.B(c)', token: '<@1>' }])).toBe('hi <@1>');
    expect(serializeMentions('hi @AxB(c)', [{ label: 'A.B(c)', token: '<@1>' }])).toBe('hi @AxB(c)');
  });
});

describe('small helpers', () => {
  it('knows the limits and the badge', () => {
    expect(textLimit(false)).toBe(2000);
    expect(textLimit(true)).toBe(1700);
    expect(unreadLabel(5)).toBe('5');
    expect(unreadLabel(99)).toBe('99');
    expect(unreadLabel(120)).toBe('99+');
  });

  it('lets only the author edit a sent message of the portal', () => {
    const mine = { id: ME, name: 'Me', kind: 'portal', discord: false } as const;
    expect(canEditMessage(msg('1', { author: mine, viaPortal: true }), ME)).toBe(true);
    expect(canEditMessage(msg('1', { author: mine, viaPortal: true, status: 'failed' }), ME)).toBe(false);
    expect(canEditMessage(msg('1', { author: mine, viaPortal: false }), ME)).toBe(false);
    expect(canEditMessage(msg('1', { viaPortal: true }), ME)).toBe(false);
  });

  it('lets the author delete in any state, and the others only with manage messages', () => {
    const mine = { id: ME, name: 'Me', kind: 'portal', discord: false } as const;
    expect(canDeleteMessage(msg('1', { author: mine, viaPortal: true, status: 'failed' }), ME, false)).toBe(
      true,
    );
    expect(canDeleteMessage(msg('1'), ME, false)).toBe(false);
    expect(canDeleteMessage(msg('1'), ME, true)).toBe(true);
    expect(canDeleteMessage(msg('1', { status: 'failed' }), ME, true)).toBe(false);
  });

  it('does not count what the person wrote on Discord as theirs, and stops moderation during a timeout', () => {
    const onDiscord = { id: ME, name: 'Me', kind: 'discord', discord: true } as const;
    expect(canDeleteMessage(msg('1', { author: onDiscord, viaPortal: false }), ME, false)).toBe(false);
    expect(canDeleteMessage(msg('1', { author: onDiscord, viaPortal: false }), ME, true)).toBe(true);
    expect(canDeleteMessage(msg('1'), ME, true, true)).toBe(false);
  });

  it('knows when a message mentions the person', () => {
    expect(mentionsMe(msg('1', { mentioned: ['x', ME] }), ME)).toBe(true);
    expect(mentionsMe(msg('1'), ME)).toBe(false);
  });
});
