import { useRef } from 'react';
import { CalendarDays, Gift, Menu, MessageCircle, User, type LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import clsx from 'clsx';
import { unreadChannelCount, useChannels } from '../api/channels';
import { useT, type MessageKey } from '../i18n';
import { usePortal } from '../lib/session';
import { useScrollPadding } from '@shared/lib/scrollPadding';

const ITEMS: { to: string; label: MessageKey; icon: LucideIcon }[] = [
  { to: '/chat', label: 'nav.chat', icon: MessageCircle },
  { to: '/events', label: 'nav.events', icon: CalendarDays },
  { to: '/giftcodes', label: 'nav.giftcodes', icon: Gift },
  { to: '/profile', label: 'nav.profile', icon: User },
  { to: '/more', label: 'nav.more', icon: Menu },
];

/** The pages of a member, fixed at the bottom of the screen, above the home indicator. */
export default function BottomBar() {
  const t = useT();
  const me = usePortal();
  // Without its module an entry would lead to a page that is not there.
  const items = ITEMS.filter(
    (i) =>
      (i.to !== '/giftcodes' || me.modules.giftcodes) &&
      (i.to !== '/chat' || me.modules.chat) &&
      (i.to !== '/events' || me.modules.events),
  );
  // `me.unread` is read again only on a return to the tab; the channels follow the stream, so they decide the dot.
  const channels = useChannels(me.modules.chat);
  const unread = channels.data ? unreadChannelCount(channels.data) > 0 : me.unread > 0;
  // The page scrolls under the bar: a focused control stops above it.
  const ref = useRef<HTMLElement>(null);
  useScrollPadding(ref, 'bottom');
  return (
    <nav
      ref={ref}
      aria-label={t('nav.label')}
      className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <ul className="mx-auto flex max-w-lg">
        {items.map(({ to, label, icon: Icon }) => (
          <li key={to} className="flex-1">
            <NavLink
              to={to}
              className={({ isActive }) =>
                clsx(
                  'flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium',
                  isActive ? 'text-primary dark:text-accent' : 'text-ink-muted',
                )
              }
            >
              <span className="relative">
                <Icon size={22} aria-hidden="true" />
                {to === '/chat' && unread && (
                  <span
                    role="img"
                    aria-label={t('chat.unreadChannels', {
                      count: channels.data ? unreadChannelCount(channels.data) : me.unread,
                    })}
                    className="absolute -top-0.5 -right-1 h-2.5 w-2.5 rounded-full bg-danger ring-2 ring-surface"
                  />
                )}
                {to === '/more' && me.tickets > 0 && (
                  <span
                    role="img"
                    aria-label={t('nav.moreUnread')}
                    className="absolute -top-0.5 -right-1 h-2.5 w-2.5 rounded-full bg-danger ring-2 ring-surface"
                  />
                )}
              </span>
              {t(label)}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
