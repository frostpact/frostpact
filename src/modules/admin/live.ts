import type { LiveEvent } from '../../core/live.ts';
import type { QueryGroup } from './api/types.ts';

/** The query groups of the panel each kind of action changes. */
export function groupsFor(event: LiveEvent): QueryGroup[] {
  // The panel does not show the chat of the portal.
  if (event.kind !== 'audit') return [];
  const prefix = event.action.split('.')[0];
  switch (prefix) {
    case 'member':
      return ['members', 'member', 'diplomats', 'requests', 'overview', 'activity'];
    case 'event':
      // The marks of attendance change the dots and the rates of the members too.
      return ['events', 'event', 'occurrence', 'attendance', 'members', 'member', 'overview', 'activity'];
    case 'giftcode':
      return ['giftcodes', 'giftcode', 'overview', 'activity'];
    case 'donations':
      return ['donations', 'donation-settings', 'activity'];
    case 'alliance':
      return ['alliances', 'me', 'members', 'diplomats', 'overview', 'activity'];
    case 'portal':
      // portal.channel.* and portal.silence*: the action tells them apart (the prefix is only `portal`).
      if (event.action.startsWith('portal.channel.')) return ['portal-channels', 'activity'];
      if (event.action.startsWith('portal.silence')) return ['member', 'activity'];
      return ['activity'];
    case 'ai':
      return ['ai-settings', 'ai-usage', 'activity'];
    default:
      return ['activity'];
  }
}
