import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Bell, BellOff, ChevronLeft, SlidersHorizontal } from 'lucide-react';
import type { PortalForum } from '@api/portal';
import { useSetMuted } from '@portal/api/chat';
import { useForum, useForumPosts } from '@portal/api/forums';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { PageError } from '@portal/layout/PageError';
import Markdown from '@portal/lib/MarkdownText';
import { portalErrorText } from '@portal/lib/errors';
import {
  forumItems,
  readForumChoice,
  saveForumChoice,
  shownSort,
  shownView,
  type ForumChoice,
} from '@portal/lib/forums';
import { homePath } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import { SEARCH_DELAY_MS } from '@portal/lib/tickets';
import { ApiError } from '@shared/api/client';
import Button from '@shared/ui/Button';
import { Skeleton } from '@shared/ui/Skeleton';
import { BottomSheet } from '../chat/MessageMenu';
import { ForumOptions, TagFilter } from './ForumFilters';
import { ForumEmpty, PostList } from './PostList';

/** The guidelines name no one: a mention in them shows as unknown, never an id. */
const NO_NAMES = { users: {}, roles: {}, channels: {} };

/** A forum of the Chat, full screen like a channel: the way back is the arrow to the Chat. */
export default function ForumPage() {
  const { forumId = '' } = useParams();
  const me = usePortal();
  if (me.member?.status !== 'approved') return <Navigate to="/" replace />;
  if (!me.modules.chat) return <Navigate to={homePath(me)} replace />;
  return <OneForum key={forumId} forumId={forumId} />;
}

function Header({ title, children }: { title: string | null; children?: ReactNode }) {
  const t = useT();
  return (
    <header className="sticky top-0 z-10 flex items-center gap-1 border-b border-line bg-surface px-2 pt-[env(safe-area-inset-top)]">
      <Link
        to="/chat"
        aria-label={t('chat.back')}
        className="grid h-12 w-12 shrink-0 place-items-center text-ink"
      >
        <ChevronLeft size={24} aria-hidden="true" />
      </Link>
      {title !== null && (
        <h1 className="min-w-0 flex-1 truncate font-display text-lg font-bold text-primary dark:text-white">
          {title}
        </h1>
      )}
      {children}
    </header>
  );
}

function OneForum({ forumId }: { forumId: string }) {
  const forum = useForum(forumId);
  const status = forum.error instanceof ApiError ? forum.error.status : 0;
  // The same answer for a forum that is not there, one this person does not see, and an address that is no id.
  if (status === 400 || status === 403 || status === 404)
    return <Navigate to="/chat" replace state={{ gone: true }} />;
  if (!forum.data) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-lg flex-col bg-surface-page">
        <Header title={null} />
        <main className="flex-1 p-4">
          {forum.isError ? (
            <PageError error={forum.error} retry={() => void forum.refetch()} />
          ) : (
            <Skeleton className="h-40 w-full" />
          )}
        </main>
      </div>
    );
  }
  return <ForumBody forum={forum.data} />;
}

function ForumBody({ forum }: { forum: PortalForum }) {
  const t = useT();
  const [choice, setChoice] = useState<ForumChoice>(() => readForumChoice(forum.id));
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [sheet, setSheet] = useState<'options' | 'notifications' | null>(null);
  const mute = useSetMuted(forum.id);
  // The search waits for the person to stop typing.
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const sort = shownSort(forum, choice);
  const view = shownView(forum, choice);
  // A tag deleted on Discord while the page is open leaves the filter.
  const known = tags.filter((id) => forum.tags.some((tag) => tag.id === id));
  const posts = useForumPosts(forum.id, { sort, tags: known, q });
  const items = forumItems(posts.data);
  const { isFetchingNextPage, fetchNextPage, isFetchNextPageError } = posts;
  // The pages of a filter that is still loading are the previous filter's: no next page to ask for yet.
  // After a failed next page the person retries with the button, the end of the list does not ask again.
  const hasNextPage = posts.hasNextPage && !posts.isPlaceholderData;
  const autoNext = hasNextPage && !isFetchNextPageError;
  // The next page comes when the end of the list is near; the button stays for who does not scroll.
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (el === null || !autoNext || typeof IntersectionObserver === 'undefined') return;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((x) => x.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
      },
      { rootMargin: '400px' },
    );
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [autoNext, isFetchingNextPage, fetchNextPage]);
  const choose = (patch: Partial<ForumChoice>) => {
    const next = { ...choice, ...patch };
    setChoice(next);
    saveForumChoice(forum.id, next);
  };
  // oxlint-disable-next-line react/purity -- the clock only decides how old the activity reads now
  const now = new Date();
  const filtered = known.length > 0 || q !== '';
  return (
    <div className="mx-auto flex min-h-dvh max-w-lg flex-col bg-surface-page">
      <Header title={forum.name}>
        <button
          type="button"
          aria-label={t('forums.notifications')}
          className="grid h-12 w-12 shrink-0 place-items-center text-ink"
          onClick={() => setSheet('notifications')}
        >
          {forum.muted ? <BellOff size={20} aria-hidden="true" /> : <Bell size={20} aria-hidden="true" />}
        </button>
      </Header>
      <main className="flex-1 space-y-3 p-4">
        {forum.guidelines !== null && (
          <details className="card p-3 text-sm">
            <summary className="min-h-11 cursor-pointer py-2 font-semibold text-ink">
              {t('forums.guidelines')}
            </summary>
            <div className="mt-2 break-words text-ink">
              <Markdown content={forum.guidelines} names={NO_NAMES} />
            </div>
          </details>
        )}
        <div className="flex gap-2">
          <input
            type="search"
            aria-label={t('forums.search')}
            placeholder={t('forums.search')}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="input h-11 min-w-0 flex-1"
          />
          <button
            type="button"
            aria-label={t('forums.options')}
            className="btn-outline min-h-11 min-w-11 px-3"
            onClick={() => setSheet('options')}
          >
            <SlidersHorizontal size={18} aria-hidden="true" />
          </button>
        </div>
        {forum.tags.length > 0 && <TagFilter tags={forum.tags} chosen={known} onChange={setTags} />}
        {posts.isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : posts.isError && !posts.data ? (
          <PageError error={posts.error} retry={() => void posts.refetch()} />
        ) : items.length === 0 ? (
          <ForumEmpty filtered={filtered} />
        ) : (
          <div aria-busy={posts.isPlaceholderData} className={posts.isPlaceholderData ? 'opacity-60' : ''}>
            <PostList forumId={forum.id} posts={items} view={view} now={now} />
          </div>
        )}
        {hasNextPage && (
          <>
            <div ref={end} />
            <Button
              variant="outline"
              className="min-h-11 w-full"
              loading={isFetchingNextPage}
              onClick={() => void fetchNextPage()}
            >
              {t('forums.more')}
            </Button>
          </>
        )}
        <Alert text={isFetchNextPageError ? portalErrorText(posts.error, t) : undefined} />
        <Alert text={mute.isError ? portalErrorText(mute.error, t) : undefined} />
      </main>
      {sheet === 'options' && (
        <ForumOptions
          forum={forum}
          sort={sort}
          view={view}
          onChange={choose}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'notifications' && (
        <BottomSheet title={forum.name} onClose={() => setSheet(null)}>
          <button
            type="button"
            className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-base hover:bg-surface-muted"
            onClick={() => {
              mute.mutate(!forum.muted);
              setSheet(null);
            }}
          >
            {forum.muted ? <Bell size={20} aria-hidden="true" /> : <BellOff size={20} aria-hidden="true" />}
            {forum.muted ? t('forums.unmute') : t('forums.mute')}
          </button>
        </BottomSheet>
      )}
    </div>
  );
}
