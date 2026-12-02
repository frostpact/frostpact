import type { PortalNotification, PortalNotificationType } from '@api/portal';
import { isMessageKey, type MessageKey, type Translate } from '@portal/i18n';

const KEYS: Record<PortalNotificationType, MessageKey> = {
  approved: 'notifications.approved',
  rejected: 'notifications.rejected',
  discord_linked: 'notifications.discord_linked',
  silenced: 'notifications.silenced',
  unsilenced: 'notifications.unsilenced',
  ticket_closed: 'notifications.ticket_closed',
  ticket_added: 'notifications.ticket_added',
  suggestion_status: 'notifications.suggestion_status',
};

/**
 * A type this build does not know (an old PWA after the server learned a new one) has no key: null. `Object.hasOwn`,
 * so a type like `constructor` (an inherited property of every object) is not found either.
 */
export const notificationKey = (type: PortalNotificationType): MessageKey | null =>
  Object.hasOwn(KEYS, type) ? KEYS[type] : null;

/** Where a notification leads; null: it stays a line. */
export function notificationLink(n: Pick<PortalNotification, 'type' | 'params'>): string | null {
  switch (n.type) {
    case 'ticket_added':
    case 'ticket_closed':
      // A closed ticket's page shows the reason; a row written before the id was in the params: the list.
      return n.params.id ? `/tickets/${encodeURIComponent(n.params.id)}` : '/tickets';
    case 'suggestion_status':
      return n.params.id ? `/suggestions/${encodeURIComponent(n.params.id)}` : '/suggestions';
    default:
      return null;
  }
}

/** The params (a reason, a name) come from staff or Discord: `t` puts them in as plain text, the page shows text. */
export const notificationText = (n: PortalNotification, t: Translate): string | null => {
  const key = notificationKey(n.type);
  if (key === null) return null;
  if (n.type !== 'suggestion_status') return t(key, n.params);
  // The status is a code of the server: its label comes from the catalog; an unknown one stays as it is.
  const label = `suggestions.status.${n.params.status ?? ''}`;
  const params = { ...n.params, status: isMessageKey(label) ? t(label) : (n.params.status ?? '') };
  return n.params.reason ? t('notifications.suggestion_statusReason', params) : t(key, params);
};

export const bellLabel = (count: number, t: Translate): string =>
  count === 0 ? t('notifications.title') : t('notifications.unread', { count });
