import { Link } from 'react-router-dom';
import { Archive, Bell, BellOff, ImageOff, Lock, MoreHorizontal, Pin } from 'lucide-react';
import type { PortalForumPost, PortalForumView } from '@api/portal';
import { useLanguage, useT } from '@portal/i18n';
import { unreadLabel } from '@portal/lib/chatModel';
import { isMediaUrl } from '@portal/lib/chatView';
import { postPath } from '@portal/lib/forums';
import { relativeTime } from '@portal/lib/present';
import { plainText } from '@portal/lib/tickets';
import Badge from '@shared/ui/Badge';

// A marker for the value in a translated sentence: the value goes in its own isolate, not into the string.
const NAME = '\u0001';

function WithName({ text, name }: { text: string; name: string }) {
  const [before = '', after = ''] = text.split(NAME);
  return (
    <>
      {before}
      <bdi>{plainText(name)}</bdi>
      {after}
    </>
  );
}

/** Pinned, locked and closed as icons with a name, and the tags of the post. */
export function PostMarks({
  post,
}: {
  post: Pick<PortalForumPost, 'pinned' | 'locked' | 'archived' | 'tags' | 'followed' | 'muted'>;
}) {
  const t = useT();
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
      {post.pinned && <Pin size={14} role="img" aria-label={t('forums.pinned')} />}
      {post.locked && <Lock size={14} role="img" aria-label={t('forums.locked')} />}
      {post.archived && <Archive size={14} role="img" aria-label={t('forums.closed')} />}
      {post.followed && <Bell size={14} role="img" aria-label={t('forums.followed')} />}
      {post.muted && <BellOff size={14} role="img" aria-label={t('forums.mutedPost')} />}
      {post.tags.map((tag) => (
        <span key={tag} className="rounded bg-surface-muted px-1.5 py-0.5">
          <bdi>{plainText(tag)}</bdi>
        </span>
      ))}
    </span>
  );
}

/** The mentions and the unread messages of a post, as the rows of the Chat show them. */
export function PostCounts({ post }: { post: Pick<PortalForumPost, 'unread' | 'mentions'> }) {
  const t = useT();
  return (
    <>
      {post.mentions > 0 && (
        <span
          role="img"
          aria-label={t('chat.mentionBadge')}
          className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-danger text-xs font-bold text-white"
        >
          @
        </span>
      )}
      {post.unread > 0 && (
        <Badge tone="primary">
          <span aria-hidden="true">{unreadLabel(post.unread)}</span>
          <span className="sr-only">{t('chat.unreadCount', { count: post.unread })}</span>
        </Badge>
      )}
    </>
  );
}

/** A post of the list: its title (bold with unread messages), the excerpt, the author, the activity and its marks. */
export function PostRow({
  forumId,
  post,
  now,
  roomForActions = false,
}: {
  forumId: string;
  post: PortalForumPost;
  now: Date;
  roomForActions?: boolean;
}) {
  const t = useT();
  const language = useLanguage();
  return (
    <Link
      to={postPath(forumId, post.id)}
      className={`block min-h-14 space-y-1 py-3 pl-4 ${roomForActions ? 'pr-12' : 'pr-4'}`}
    >
      <span className="flex items-start gap-2">
        <span className={`min-w-0 flex-1 break-words text-ink ${post.unread > 0 ? 'font-semibold' : ''}`}>
          <bdi>{plainText(post.title)}</bdi>
        </span>
        <PostCounts post={post} />
      </span>
      {post.excerpt !== '' && (
        <span className="line-clamp-2 block break-words text-sm text-ink-muted">
          <bdi>{plainText(post.excerpt)}</bdi>
        </span>
      )}
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
        <span>
          <WithName text={t('forums.by', { name: NAME })} name={post.author.name ?? t('chat.formerMember')} />
        </span>
        <time dateTime={post.lastActivityAt}>
          {t('forums.active', { time: relativeTime(post.lastActivityAt, now, language) })}
        </time>
        <PostMarks post={post} />
      </span>
    </Link>
  );
}

/** A post of the gallery: its picture (decoration: the title says what it is), the title, its marks and counts. */
export function PostCard({ forumId, post }: { forumId: string; post: PortalForumPost }) {
  return (
    <Link to={postPath(forumId, post.id)} className="card block h-full overflow-hidden">
      {isMediaUrl(post.image) ? (
        <img
          src={post.image}
          alt=""
          loading="lazy"
          className="aspect-square w-full bg-surface-muted object-cover"
        />
      ) : (
        <span
          aria-hidden="true"
          className="grid aspect-square w-full place-items-center bg-surface-muted text-ink-faint"
        >
          <ImageOff size={24} />
        </span>
      )}
      <span className="block space-y-1 p-2">
        <span className="flex items-start gap-1">
          <span
            className={`min-w-0 flex-1 break-words text-sm text-ink ${post.unread > 0 ? 'font-semibold' : ''}`}
          >
            <bdi>{plainText(post.title)}</bdi>
          </span>
          <PostCounts post={post} />
        </span>
        <PostMarks post={post} />
      </span>
    </Link>
  );
}

/** The posts as a list or as a gallery (two columns on a phone). */
export function PostList({
  forumId,
  posts,
  view,
  now,
  onActions,
}: {
  forumId: string;
  posts: readonly PortalForumPost[];
  view: PortalForumView;
  now: Date;
  onActions?: (post: PortalForumPost) => void;
}) {
  const t = useT();
  const actions = (p: PortalForumPost) =>
    onActions && (
      <button
        type="button"
        aria-label={`${t('forums.postActions')}: ${plainText(p.title)}`}
        className="absolute top-1 right-1 grid h-11 w-11 place-items-center rounded-full bg-surface/80 text-ink-muted"
        onClick={() => onActions(p)}
      >
        <MoreHorizontal size={20} aria-hidden="true" />
      </button>
    );
  if (view === 'gallery') {
    return (
      <ul aria-label={t('forums.posts')} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {posts.map((p) => (
          <li key={p.id} className={onActions ? 'relative' : undefined}>
            <PostCard forumId={forumId} post={p} />
            {actions(p)}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul aria-label={t('forums.posts')} className="card divide-y divide-line overflow-hidden">
      {posts.map((p) => (
        <li key={p.id} className={onActions ? 'relative' : undefined}>
          <PostRow forumId={forumId} post={p} now={now} roomForActions={onActions !== undefined} />
          {actions(p)}
        </li>
      ))}
    </ul>
  );
}

/** No posts at all, or none that passes the filters: said as a status, so a search that empties the list is heard. */
export function ForumEmpty({ filtered }: { filtered: boolean }) {
  const t = useT();
  return (
    <p role="status" className="card p-5 text-sm text-ink-muted">
      {filtered ? t('forums.noMatch') : t('forums.empty')}
    </p>
  );
}
