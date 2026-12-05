import type { LucideIcon } from 'lucide-react';
import { Bot, Building2, CalendarDays, Gift, Heart, Users } from 'lucide-react';
import type { ActivityEntry, ActivityGroup } from '@api/admin';

/** The groups of Activity; the server counts and filters by them. */
export const ACTIVITY_GROUPS: { key: ActivityGroup; label: string; icon: LucideIcon; adminOnly?: boolean }[] =
  [
    { key: 'members', label: 'Members', icon: Users },
    { key: 'events', label: 'Events', icon: CalendarDays },
    { key: 'giftcodes', label: 'Gift codes', icon: Gift },
    { key: 'donations', label: 'Donations', icon: Heart, adminOnly: true },
    { key: 'alliances', label: 'Alliances', icon: Building2, adminOnly: true },
    { key: 'system', label: 'System', icon: Bot },
  ];
export const GROUP_ICON = Object.fromEntries(ACTIVITY_GROUPS.map((g) => [g.key, g.icon])) as Record<
  ActivityGroup,
  LucideIcon
>;

/** The group of an action by its prefix, as the server counts it (split_part(action, '.', 1)). */
export function groupOf(action: string): ActivityGroup {
  const p = action.split('.')[0];
  if (p === 'member' || p === 'portal' || p === 'chat') return 'members';
  if (p === 'event') return 'events';
  if (p === 'giftcode') return 'giftcodes';
  if (p === 'donations') return 'donations';
  if (p === 'alliance') return 'alliances';
  return 'system';
}

const d = (e: ActivityEntry, k: string) => String(e.details[k] ?? '');

const AI_FEATURE_TEXT: Record<string, string> = {
  translate: 'the translations',
  writing: 'the writing help',
};

/** The sentence of a row: who did it (null = the bot, no actor prefix) and what happened. */
export function describe(e: ActivityEntry): { actor: string | null; text: string; system: boolean } {
  const t = e.targetText;
  const system = e.actor.id === 'system';
  const mk = (text: string) => ({ actor: system ? null : e.actor.name, text, system });
  switch (e.action) {
    case 'member.left':
      return { actor: null, text: `${t} left the server`, system: true };
    case 'member.rank':
      return mk(`changed ${t} rank from ${d(e, 'from')} to ${d(e, 'to')}`);
    case 'member.approved':
      return mk(`approved ${t} as ${d(e, 'rank')} in ${d(e, 'alliance')}`);
    case 'member.rejected':
      return mk(`rejected the request of ${t}${d(e, 'reason') ? ` (${d(e, 'reason')})` : ''}`);
    case 'member.added':
      return mk(`added ${t} to ${d(e, 'alliance')} as ${d(e, 'rank')}`);
    case 'member.removed':
      return mk(`removed ${t} from the alliance`);
    case 'member.transferred':
      return mk(`moved ${t} from ${d(e, 'from')} to ${d(e, 'to')}`);
    case 'member.diplomat_added':
      return mk(`gave the Diplomat role to ${t}`);
    case 'member.diplomat_removed':
      return mk(`removed the Diplomat role from ${t}`);
    case 'member.unregistered':
      return { actor: e.actor.name, text: 'deleted their registration', system };
    case 'portal.link.created':
      return mk(`created a sign-in link to the portal for ${t}`);
    case 'portal.discord.linked':
      return mk(`linked the Discord account of ${t}`);
    case 'portal.sessions.revoked':
      return mk(`signed ${t} out of the portal`);
    case 'portal.channel.link':
      return mk(`linked ${t} to the portal`);
    case 'portal.channel.unlink':
      return mk(`unlinked ${t} from the portal`);
    case 'portal.silence':
      return mk(`silenced ${t} in the portal`);
    case 'portal.silence.lifted':
      return mk(`lifted the silence of ${t} in the portal`);
    case 'chat.delete':
      return mk(`deleted a message of ${t} in the portal chat`);
    case 'portal.forum.post.pin':
      return mk(`pinned the forum post ${d(e, 'title')}`);
    case 'portal.forum.post.unpin':
      return mk(`unpinned the forum post ${d(e, 'title')}`);
    case 'portal.forum.post.lock':
      return mk(`locked the forum post ${d(e, 'title')}`);
    case 'portal.forum.post.unlock':
      return mk(`unlocked the forum post ${d(e, 'title')}`);
    case 'portal.forum.post.close':
      return mk(`closed the forum post ${d(e, 'title')}`);
    case 'portal.forum.post.reopen':
      return mk(`reopened the forum post ${d(e, 'title')}`);
    case 'portal.forum.post.edit':
      return mk(`edited the forum post ${d(e, 'title')}`);
    case 'portal.forum.post.delete':
      return mk(`deleted the forum post ${d(e, 'title')}`);
    case 'event.create':
      return mk(`created ${t}`);
    case 'event.edit':
      return mk(`edited ${t}`);
    case 'event.pause':
      return mk(`paused ${t}`);
    case 'event.resume':
      return mk(`resumed ${t}`);
    case 'event.skip':
      return mk(`skipped an occurrence of ${t}`);
    case 'event.delete':
      return mk(`deleted ${t}`);
    case 'event.attendance':
      return d(e, 'from') === 'answers'
        ? mk(`marked the attendance of ${t} from the answers`)
        : mk(`marked ${t} ${e.details.present === true ? 'present' : 'absent'} at ${d(e, 'event')}`);
    case 'giftcode.add':
      return mk(`added gift code ${t}`);
    case 'giftcode.pause':
      return mk(`paused the gift code queue${d(e, 'reason') ? ` (${d(e, 'reason')})` : ''}`);
    case 'giftcode.resume':
      return mk('resumed the gift code queue');
    case 'donations.update':
      return mk('updated the donations panel');
    case 'alliance.add':
      return mk(`added the alliance ${t}`);
    case 'alliance.archive':
      return mk(`archived the alliance ${t}`);
    case 'setup.apply':
      return mk(`applied the ${t} setup`);
    case 'export.members':
      return mk(`exported the members (${d(e, 'alliance')}) to CSV`);
    case 'export.attendance':
      return mk(`exported the attendance (${d(e, 'alliance')}) to CSV`);
    case 'ai.settings.update':
      return mk(`changed the AI settings of ${AI_FEATURE_TEXT[t] ?? t}`);
    case 'export.ai_usage':
      return mk('exported the AI usage to CSV');
    default:
      return mk(`${e.action} ${t}`.trim());
  }
}

/** Where a row came from, when it was not Discord: the label next to the row. */
export const viaText = (via: ActivityEntry['via']): string | null =>
  via === 'panel' ? 'via panel' : via === 'portal' ? 'via portal' : null;

/** The UTC day of a row: the log is grouped by it. */
export const dayKey = (iso: string) => iso.slice(0, 10);
