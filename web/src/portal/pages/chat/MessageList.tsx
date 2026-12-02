import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import type { PortalChannel, PortalMe, PortalMessage, PortalNames } from '@api/portal';
import { useLanguage, useT } from '@portal/i18n';
import { groupRuns } from '@portal/lib/chatModel';
import MessageItem, { type ItemActions } from './MessageItem';

const NEAR_BOTTOM_PX = 80;

/**
 * The conversation: runs of messages with the date of each day and the line of the first unread one. It stays at the
 * bottom while the person is there, keeps its place when older messages arrive above, and asks for them when the top
 * comes into view (the button does the same).
 */
export default function MessageList({
  scrollRef,
  messages,
  names,
  me,
  channel,
  timedOut,
  dividerId,
  hasMore,
  loadingOlder,
  onLoadOlder,
  actions,
  label,
}: {
  /** The name of the log for a screen reader; the default is "# channel". */
  label?: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  messages: PortalMessage[];
  names: PortalNames;
  me: PortalMe;
  channel: PortalChannel;
  timedOut: boolean;
  /** The first message that was unread when the channel opened. */
  dividerId: string | null;
  hasMore: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  actions: ItemActions;
}) {
  const t = useT();
  const language = useLanguage();
  const runs = useMemo(() => groupRuns(messages), [messages]);
  const sentinel = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const placed = useRef(false);
  const firstId = useRef<string | null>(null);
  const lastId = useRef<string | null>(null);
  const height = useRef(0);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const first = messages[0]?.id ?? null;
    const last = messages.at(-1)?.id ?? null;
    if (!placed.current) {
      if (messages.length > 0) {
        placed.current = true;
        const line = el.querySelector<HTMLElement>('[data-divider]');
        el.scrollTop = line ? Math.max(0, line.offsetTop - 16) : el.scrollHeight;
        stick.current = line === null;
      }
    } else if (last === lastId.current && first !== firstId.current) {
      // Older messages came in above: the same message stays where the eye was.
      el.scrollTop += el.scrollHeight - height.current;
    } else if (last !== lastId.current && stick.current) {
      el.scrollTop = el.scrollHeight;
    }
    firstId.current = first;
    lastId.current = last;
    height.current = el.scrollHeight;
  });

  useEffect(() => {
    const root = scrollRef.current;
    const top = sentinel.current;
    if (!root || !top || !hasMore || loadingOlder || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onLoadOlder();
      },
      { root, rootMargin: '200px 0px 0px 0px' },
    );
    observer.observe(top);
    return () => observer.disconnect();
  }, [scrollRef, hasMore, loadingOlder, onLoadOlder]);

  const day = new Intl.DateTimeFormat(language, { dateStyle: 'long' });

  return (
    <div
      ref={scrollRef}
      role="log"
      aria-label={label ?? `# ${channel.name}`}
      className="relative flex-1 overflow-y-auto overscroll-contain py-2"
      // The browser's own scroll anchoring would add to the correction below (Chromium and Firefox have it, Safari
      // does not): off, so the one correction is ours everywhere.
      style={{ overflowAnchor: 'none' }}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
      }}
    >
      <div ref={sentinel} aria-hidden="true" />
      {hasMore ? (
        <div className="flex justify-center py-2">
          <button type="button" className="btn-outline btn-sm" disabled={loadingOlder} onClick={onLoadOlder}>
            {loadingOlder ? t('common.loading') : t('chat.loadOlder')}
          </button>
        </div>
      ) : (
        <p className="px-4 py-3 text-center text-xs text-ink-muted">{t('chat.beginning')}</p>
      )}
      {runs.map((run) => (
        <Fragment key={run.message.id}>
          {run.newDay && (
            <div className="mt-3 flex items-center gap-3 px-4 text-xs text-ink-muted">
              <span className="h-px flex-1 bg-line" />
              <time dateTime={run.message.createdAt}>{day.format(new Date(run.message.createdAt))}</time>
              <span className="h-px flex-1 bg-line" />
            </div>
          )}
          {run.message.id === dividerId && (
            <div data-divider className="mt-3 flex items-center gap-3 px-4 text-xs font-semibold text-danger">
              <span className="h-px flex-1 bg-danger/40" />
              {t('chat.newMessages')}
              <span className="h-px flex-1 bg-danger/40" />
            </div>
          )}
          <MessageItem
            run={run}
            names={names}
            me={me}
            channel={channel}
            timedOut={timedOut}
            actions={actions}
          />
        </Fragment>
      ))}
    </div>
  );
}
