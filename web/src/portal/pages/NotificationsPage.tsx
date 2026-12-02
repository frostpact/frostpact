import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMarkNotificationsRead, useNotifications } from '@portal/api/alerts';
import { useLanguage, useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { notificationLink, notificationText } from '@portal/lib/notifications';
import { relativeTime } from '@portal/lib/present';
import { Skeleton } from '@shared/ui/Skeleton';

/** The last 30 days. What is loaded is marked as read, once for each newest id (no loop with /me). */
export default function NotificationsPage() {
  const t = useT();
  const language = useLanguage();
  const query = useNotifications();
  const mark = useMarkNotificationsRead();
  const data = query.data;
  const newest = data?.notifications[0]?.id;
  const unread = data?.unread ?? 0;
  // The newest id already sent. A failed PUT is not retried in this visit, on purpose: `onSettled` reads the list and
  // /me again, and a retry on each read would loop.
  const marked = useRef<string | null>(null);
  const { mutate } = mark;
  // The ids that were unread when they first showed up: the bold stays after the PUT makes them read.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const list = data?.notifications;
  // Adjusting state while rendering (the documented pattern), not in an effect: no extra paint without the bold.
  const add = list ? list.filter((n) => !n.read && !fresh.has(n.id)).map((n) => n.id) : [];
  if (add.length > 0) setFresh(new Set([...fresh, ...add]));
  useEffect(() => {
    if (newest === undefined || unread === 0 || marked.current === newest) return;
    marked.current = newest;
    mutate(newest);
  }, [newest, unread, mutate]);
  // oxlint-disable-next-line react/purity -- the date only decides what to show now; a re-render may recompute it
  const now = new Date();
  return (
    <div className="space-y-4">
      <h1 className="font-display text-xl font-bold text-primary dark:text-white">
        {t('notifications.title')}
      </h1>
      {query.isPending && <Skeleton className="h-28 w-full" />}
      {query.isError && !data && <PageError error={query.error} retry={() => void query.refetch()} />}
      {data && data.notifications.length === 0 && (
        <p className="card p-5 text-sm text-ink-muted">{t('notifications.empty')}</p>
      )}
      {data && data.notifications.length > 0 && (
        <ul className="space-y-2">
          {data.notifications.map((n) => {
            // A type of a newer server has no text here: the row is skipped (a generic line would say nothing),
            // but it is still marked as read, because `newest` comes from the whole list.
            const text = notificationText(n, t);
            if (text === null) return null;
            const to = notificationLink(n);
            const body = (
              <>
                <p className={`text-sm text-ink ${!n.read || fresh.has(n.id) ? 'font-semibold' : ''}`}>
                  {text}
                </p>
                <time dateTime={n.createdAt} className="mt-1 block text-xs text-ink-muted">
                  {relativeTime(n.createdAt, now, language)}
                </time>
              </>
            );
            return (
              <li key={n.id}>
                {to === null ? (
                  <div className="card p-4">{body}</div>
                ) : (
                  <Link to={to} className="card block p-4">
                    {body}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
