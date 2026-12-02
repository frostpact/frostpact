import type { PortalGiftCodes, PortalMe } from '@api/portal';
import type { MessageKey, PortalLanguage } from '@portal/i18n';

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
type GiftStatus = PortalGiftCodes['codes'][number]['accounts'][number]['status'];

/** The tones of `Badge` for the result of a gift code on an account. */
export const GIFT_STATUS_TONE: Record<GiftStatus, Tone> = {
  pending: 'info',
  success: 'success',
  already_claimed: 'neutral',
  failed: 'danger',
  skipped: 'warning',
};

export const giftStatusKey = (status: GiftStatus) =>
  `giftcodes.status.${status}` as const satisfies MessageKey;

/** Where the start page of an approved member is: the first entry of the bar, Chat, Events, Gift codes, Profile. */
export const homePath = (me: Pick<PortalMe, 'modules'>) =>
  me.modules.chat
    ? '/chat'
    : me.modules.events
      ? '/events'
      : me.modules.giftcodes
        ? '/giftcodes'
        : '/profile';

/** The classes of an attendance dot; the states the server sends are the ones of the panel (minus `notmember`). */
export const DOT_STYLE: Record<string, string> = {
  present: 'bg-success',
  going: 'bg-success/50',
  maybe: 'bg-warning',
  absent: 'bg-danger',
  notgoing: 'bg-danger/40',
  noanswer: 'bg-line-strong',
};

const DOT_KEYS = ['present', 'going', 'maybe', 'absent', 'notgoing', 'noanswer'] as const;
export function dotKey(state: string): MessageKey {
  return `profile.dot.${(DOT_KEYS as readonly string[]).includes(state) ? state : 'noanswer'}` as MessageKey;
}

/** The attendance card exists only with something to show (no rate and no dots: no card). */
export function hasAttendance(
  a: { rate30: number | null; dots: readonly unknown[] } | null,
): a is { rate30: number | null; dots: readonly unknown[] } {
  return a !== null && (a.rate30 !== null || a.dots.length > 0);
}

export const fmtRate = (rate: number) => `${Math.round(rate)}%`;

/** "3 days ago" in the language of the person (Intl, not the English-only helper of the panel). */
export function relativeTime(date: string, now: Date, lang: PortalLanguage): string {
  const ms = new Date(date).getTime() - now.getTime();
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  const minutes = Math.round(ms / 60000);
  if (Math.abs(minutes) < 60) return rtf.format(minutes, 'minute');
  const hours = Math.round(ms / 3600000);
  if (Math.abs(hours) < 24) return rtf.format(hours, 'hour');
  const days = Math.round(ms / 86400000);
  if (Math.abs(days) < 45) return rtf.format(days, 'day');
  return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(date));
}

/** The state field of the manual form: digits only, as the server wants them (1 to 99999). */
export const isValidState = (value: string) => /^\d{1,5}$/.test(value) && Number(value) >= 1;

/** The switch of the staff pushes: Admins, Moderators, R4 and R5, with or without the panel. */
export const offersStaffPush = (me: Pick<PortalMe, 'staff'>): boolean =>
  me.staff.isAdmin || me.staff.isModerator || me.staff.level >= 4;

/** Who has the panel gets the requests too; the others the new tickets only. */
export const staffPushKey = (me: Pick<PortalMe, 'panelUrl'>): MessageKey =>
  me.panelUrl === null ? 'push.staffTickets' : 'push.staffBoth';
