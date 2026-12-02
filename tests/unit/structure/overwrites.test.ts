import { PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  BOT_ALLOW,
  desiredOverwrites,
  maskFor,
  REPLY,
  SEND,
  targetKey,
  VIEW,
} from '../../../src/modules/structure/overwrites.ts';
import type { DesiredOverwrite, TargetRef } from '../../../src/modules/structure/types.ts';

const ctx = {
  alliances: [
    { id: 1, tag: 'ELM' },
    { id: 2, tag: 'ABC' },
  ],
  ownAllianceId: null,
};
const find = (list: DesiredOverwrite[], t: TargetRef) =>
  list.find((o) => targetKey(o.target) === targetKey(t));
const text = maskFor('text');

describe('desiredOverwrites', () => {
  it('makes a public channel read-only for everyone', () => {
    const ows = desiredOverwrites({ view: ['everyone'], send: [], manage: [] }, ctx, 'text');
    expect(ows).toHaveLength(2);
    expect(find(ows, { type: 'everyone' })).toMatchObject({ allow: VIEW & text, deny: SEND & text });
    expect(find(ows, { type: 'bot' })).toMatchObject({ allow: BOT_ALLOW & text, deny: 0n });
  });

  it('hides members-only channels from everyone and opens them to every alliance', () => {
    const ows = desiredOverwrites({ view: ['members'], send: ['members'], manage: [] }, ctx, 'category');
    expect(find(ows, { type: 'everyone' })).toMatchObject({ allow: 0n, deny: P.ViewChannel });
    for (const allianceId of [1, 2]) {
      expect(find(ows, { type: 'role', key: 'member', allianceId })).toMatchObject({
        allow: VIEW | SEND,
        deny: 0n,
      });
    }
  });

  it('denies SEND to viewers that cannot write, so staff allows win', () => {
    const ows = desiredOverwrites({ view: ['members', 'r5'], send: ['r5'], manage: [] }, ctx, 'text');
    expect(find(ows, { type: 'role', key: 'member', allianceId: 1 })).toMatchObject({
      allow: VIEW & text,
      deny: SEND & text,
    });
    expect(find(ows, { type: 'role', key: 'r5', allianceId: 1 })).toMatchObject({
      allow: (VIEW | SEND) & text,
      deny: 0n,
    });
  });

  it('resolves own-* principals to the category alliance only', () => {
    const ows = desiredOverwrites(
      { view: ['own-r4', 'own-r5'], send: ['own-r4', 'own-r5'], manage: [] },
      { ...ctx, ownAllianceId: 2 },
      'text',
    );
    expect(find(ows, { type: 'role', key: 'r4', allianceId: 2 })).toBeDefined();
    expect(find(ows, { type: 'role', key: 'r4', allianceId: 1 })).toBeUndefined();
  });

  it('keeps voice permissions on voice channels and drops them on text channels', () => {
    const voice = desiredOverwrites({ view: ['members'], send: ['members'], manage: [] }, ctx, 'voice');
    const textual = desiredOverwrites({ view: ['members'], send: ['members'], manage: [] }, ctx, 'text');
    const memberOf = (l: DesiredOverwrite[]) =>
      find(l, { type: 'role', key: 'member', allianceId: 1 })?.allow ?? 0n;
    expect(memberOf(voice) & P.Connect).toBe(P.Connect);
    expect(memberOf(textual) & P.Connect).toBe(0n);
    expect(memberOf(voice) & P.SendMessagesInThreads).toBe(0n);
    expect(memberOf(textual) & P.SendMessagesInThreads).toBe(P.SendMessagesInThreads);
  });

  it('denies creating threads where a principal can only read, and allows it to writers', () => {
    const threads = P.CreatePublicThreads | P.CreatePrivateThreads;
    const readOnly = desiredOverwrites({ view: ['everyone'], send: [], manage: [] }, ctx, 'text');
    expect(find(readOnly, { type: 'everyone' })!.deny & threads).toBe(threads);
    const writable = desiredOverwrites({ view: ['members'], send: ['members'], manage: [] }, ctx, 'text');
    expect(find(writable, { type: 'role', key: 'member', allianceId: 1 })!.allow & threads).toBe(threads);
    const voice = desiredOverwrites({ view: ['members'], send: ['members'], manage: [] }, ctx, 'voice');
    for (const o of voice) {
      expect(o.allow & threads).toBe(0n);
      expect(o.deny & threads).toBe(0n);
    }
  });

  it('lets forum readers reply in the posts without creating posts or threads', () => {
    const forum = maskFor('forum');
    const ows = desiredOverwrites(
      { view: ['members', 'r5'], send: [], manage: [], reply: ['members', 'r5'] },
      ctx,
      'forum',
    );
    const member = find(ows, { type: 'role', key: 'member', allianceId: 1 });
    expect(member).toEqual({
      target: { type: 'role', key: 'member', allianceId: 1 },
      allow: (VIEW | REPLY) & forum,
      deny: P.SendMessages,
    });
    expect(member!.allow & P.SendMessagesInThreads).toBe(P.SendMessagesInThreads);
    const threads = P.CreatePublicThreads | P.CreatePrivateThreads | P.Connect | P.Speak;
    for (const o of ows) {
      expect(o.allow & threads).toBe(0n);
      expect(o.deny & threads).toBe(0n);
    }
    expect(find(ows, { type: 'bot' })?.allow).toBe(BOT_ALLOW & forum);
    expect(find(ows, { type: 'everyone' })).toMatchObject({ allow: 0n, deny: P.ViewChannel });
  });

  it('gives the Moderator one overwrite on its own role', () => {
    const ows = desiredOverwrites(
      { view: ['members', 'moderator'], send: ['moderator'], manage: [] },
      ctx,
      'text',
    );
    expect(find(ows, { type: 'role', key: 'moderator', allianceId: null })).toEqual({
      target: { type: 'role', key: 'moderator', allianceId: null },
      allow: (VIEW | SEND) & text,
      deny: 0n,
    });
    expect(find(ows, { type: 'role', key: 'member', allianceId: 1 })?.deny).toBe(SEND & text);
  });

  it('returns overwrites in a stable order', () => {
    const a = desiredOverwrites({ view: ['r5', 'members'], send: [], manage: [] }, ctx, 'text');
    const b = desiredOverwrites({ view: ['members', 'r5'], send: [], manage: [] }, ctx, 'text');
    expect(a.map((o) => targetKey(o.target))).toEqual(b.map((o) => targetKey(o.target)));
  });
});
