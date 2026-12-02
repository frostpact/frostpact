import { PermissionFlagsBits as P } from 'discord.js';
import type { Principal, ResolvedAccess } from './template.ts';
import type { AllianceRef, DesiredOverwrite, TargetRef } from './types.ts';

export const VIEW = P.ViewChannel | P.ReadMessageHistory | P.Connect;
export const SEND =
  P.SendMessages |
  P.SendMessagesInThreads |
  P.CreatePublicThreads |
  P.CreatePrivateThreads |
  P.AddReactions |
  P.AttachFiles |
  P.EmbedLinks |
  P.UseExternalEmojis |
  P.Speak;
export const MANAGE = P.ManageMessages | P.ManageThreads;
export const BOT_ALLOW = VIEW | SEND | MANAGE;
/** Forum channels: writing in the posts. Creating a post is Send Messages, which REPLY leaves out. */
export const REPLY =
  P.SendMessagesInThreads | P.AddReactions | P.AttachFiles | P.EmbedLinks | P.UseExternalEmojis;

const VOICE_ONLY = P.Connect | P.Speak;
const THREAD_ONLY =
  P.SendMessagesInThreads | P.CreatePublicThreads | P.CreatePrivateThreads | P.ManageThreads;

/** The posts of a forum are its threads: the bot does not set the thread-creation bits there. */
const FORUM_UNUSED = VOICE_ONLY | P.CreatePublicThreads | P.CreatePrivateThreads;

export type OverwriteKind = 'category' | 'text' | 'voice' | 'forum';

export function maskFor(kind: OverwriteKind): bigint {
  if (kind === 'text') return ~VOICE_ONLY;
  if (kind === 'forum') return ~FORUM_UNUSED;
  if (kind === 'voice') return ~THREAD_ONLY;
  return ~0n;
}

export interface OverwriteContext {
  alliances: readonly AllianceRef[];
  ownAllianceId: number | null;
}

export function targetKey(t: TargetRef): string {
  return t.type === 'role' ? `role:${t.key}:${t.allianceId ?? '-'}` : t.type;
}

function principalTargets(p: Principal, ctx: OverwriteContext): TargetRef[] {
  const everyAlliance = (key: 'member' | 'r4' | 'r5'): TargetRef[] =>
    ctx.alliances.map((a) => ({ type: 'role', key, allianceId: a.id }));
  const ownAlliance = (key: 'member' | 'r4' | 'r5'): TargetRef[] => {
    if (ctx.ownAllianceId === null) throw new Error(`"${p}" used outside an alliance category`);
    return [{ type: 'role', key, allianceId: ctx.ownAllianceId }];
  };
  switch (p) {
    case 'everyone':
      return [{ type: 'everyone' }];
    case 'guest':
    case 'diplomat':
    case 'moderator':
      return [{ type: 'role', key: p, allianceId: null }];
    case 'members':
      return everyAlliance('member');
    case 'r4':
      return everyAlliance('r4');
    case 'r5':
      return everyAlliance('r5');
    case 'own-members':
      return ownAlliance('member');
    case 'own-r4':
      return ownAlliance('r4');
    case 'own-r5':
      return ownAlliance('r5');
  }
}

export function desiredOverwrites(
  access: ResolvedAccess,
  ctx: OverwriteContext,
  kind: OverwriteKind,
): DesiredOverwrite[] {
  const entries = new Map<string, DesiredOverwrite>();
  const entry = (t: TargetRef): DesiredOverwrite => {
    const k = targetKey(t);
    let e = entries.get(k);
    if (!e) {
      e = { target: t, allow: 0n, deny: 0n };
      entries.set(k, e);
    }
    return e;
  };
  const everyone = entry({ type: 'everyone' });
  const grant = (list: readonly Principal[], bits: bigint) => {
    for (const p of list) for (const t of principalTargets(p, ctx)) entry(t).allow |= bits;
  };
  grant(access.view, VIEW);
  grant(access.send, SEND);
  grant(access.reply ?? [], REPLY);
  grant(access.manage, MANAGE);
  // Who sees the channel is denied the SEND bits it was not given (in a forum, with REPLY: creating posts).
  for (const e of entries.values()) {
    if ((e.allow & VIEW) !== 0n) e.deny |= SEND & ~e.allow;
  }
  if ((everyone.allow & VIEW) === 0n) everyone.deny |= P.ViewChannel;
  entry({ type: 'bot' }).allow |= BOT_ALLOW;

  const mask = maskFor(kind);
  return [...entries.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, e]) => ({ target: e.target, allow: e.allow & mask, deny: e.deny & mask }));
}

/** WAR ROOM channels: hidden from everyone, open to the member roles of the chosen alliances. */
export function sharedTempOverwrites(allianceIds: readonly number[]): DesiredOverwrite[] {
  const mask = maskFor('text');
  return [
    { target: { type: 'everyone' }, allow: 0n, deny: P.ViewChannel },
    { target: { type: 'bot' }, allow: BOT_ALLOW & mask, deny: 0n },
    ...allianceIds.map((allianceId): DesiredOverwrite => ({
      target: { type: 'role', key: 'member', allianceId },
      allow: (VIEW | SEND) & mask,
      deny: 0n,
    })),
  ];
}
