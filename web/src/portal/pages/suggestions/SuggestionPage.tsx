import { lazy, Suspense, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import type { PortalMe, PortalSuggestion } from '@api/portal';
import { useSuggestion } from '@portal/api/suggestions';
import { useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { homePath } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import { suggestionStatusKey, suggestionStatusTone } from '@portal/lib/suggestions';
import { plainText } from '@portal/lib/tickets';
import { ApiError } from '@shared/api/client';
import Badge from '@shared/ui/Badge';
import Conversation, { ConversationSkeleton } from '../chat/Conversation';
import Votes from './Votes';

const StatusSheet = lazy(() => import('./StatusSheet'));

// A marker for the value in a translated sentence: the value goes in its own isolate, not into the string.
const NAME = '\u0001';

/** The page of one suggestion, full screen like a chat: its card on top, then the replies when there is a thread. */
export default function SuggestionPage() {
  const { id = '' } = useParams();
  const me = usePortal();
  if (me.member?.status !== 'approved') return <Navigate to="/" replace />;
  if (!me.modules.suggestions) return <Navigate to={homePath(me)} replace />;
  return <OneSuggestion key={id} id={id} me={me} />;
}

function OneSuggestion({ id, me }: { id: string; me: PortalMe }) {
  const t = useT();
  const query = useSuggestion(id);
  const [changing, setChanging] = useState(false);
  const status = query.error instanceof ApiError ? query.error.status : 0;
  // The same answer for a suggestion that does not exist, one in a forum this person does not see and an address that
  // is no suggestion id.
  if (status === 400 || status === 403 || status === 404) return <Navigate to="/suggestions" replace />;
  const s = query.data;
  const back = t('suggestions.back');
  if (!s) {
    if (query.isError)
      return (
        <div className="mx-auto grid h-dvh max-w-lg place-items-center p-4">
          <PageError error={query.error} retry={() => void query.refetch()} />
        </div>
      );
    return <ConversationSkeleton backTo="/suggestions" backLabel={back} />;
  }

  const title = plainText(s.title);
  const header = (
    <div className="bg-surface px-4 py-3">
      <Card suggestion={s} onChange={() => setChanging(true)} />
    </div>
  );
  const sheet = changing && (
    <Suspense fallback={null}>
      <StatusSheet suggestion={s} onClose={() => setChanging(false)} />
    </Suspense>
  );

  const closed = s.status === 'rejected' || s.status === 'done';
  const body =
    s.thread !== null ? (
      <Conversation
        channel={s.thread}
        me={me}
        title={title}
        label={title}
        backTo="/suggestions"
        backLabel={back}
        header={header}
        closedNote={closed && !s.thread.can.write ? t('suggestions.closedReplies') : undefined}
        onGone={() => void query.refetch()}
      />
    ) : (
      <div className="mx-auto flex h-dvh max-w-lg flex-col bg-surface-page">
        <header className="flex items-center gap-1 border-b border-line bg-surface px-2 pt-[env(safe-area-inset-top)]">
          <Link
            to="/suggestions"
            aria-label={back}
            className="grid h-12 w-12 shrink-0 place-items-center text-ink"
          >
            <ChevronLeft size={24} aria-hidden="true" />
          </Link>
          <h1 className="min-w-0 truncate font-display text-lg font-bold text-primary dark:text-white">
            {title}
          </h1>
        </header>
        <div className="flex-1 overflow-y-auto">
          {header}
          <p className="m-4 text-sm text-ink-muted">{t('suggestions.repliesOff')}</p>
        </div>
      </div>
    );
  // The sheet keeps its place in both layouts. A read of the suggestion can come without the replies (the post not read
  // now) while the sheet is open: a sheet mounted again would lose what was chosen and written, and TanStack Query drops
  // the callbacks of `mutate` of the one that left (closing the sheet after Save).
  return (
    <>
      {body}
      {sheet}
    </>
  );
}

/**
 * The card: everything is plain text (never the markdown of the chat). The author of an anonymous suggestion is not
 * worked out from anything: the page has `author: null` and says "Anonymous member", and only the author reads that
 * their replies show their name.
 */
function Card({ suggestion: s, onChange }: { suggestion: PortalSuggestion; onChange: () => void }) {
  const t = useT();
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={suggestionStatusTone(s.status)}>{t(suggestionStatusKey(s.status))}</Badge>
        {s.allianceTag !== null && (
          <span className="rounded bg-surface-muted px-1.5 py-0.5 text-xs text-ink-muted">
            <bdi>{plainText(s.allianceTag)}</bdi>
          </span>
        )}
      </div>
      <p className="break-words text-base font-semibold text-ink">
        <bdi>{plainText(s.title)}</bdi>
      </p>
      <p className="text-ink-muted">
        {s.author === null ? (
          t('suggestions.byAnonymous')
        ) : (
          <WithName text={t('suggestions.by', { name: NAME })} name={s.author} />
        )}
      </p>
      <p className="whitespace-pre-wrap break-words text-ink">
        <bdi>{plainText(s.body)}</bdi>
      </p>
      {s.statusReason !== null && (
        <p className="text-ink-muted">
          <WithName text={t('suggestions.reason', { reason: NAME })} name={s.statusReason} />
        </p>
      )}
      {s.own && s.anonymous && <p className="text-xs text-ink-muted">{t('suggestions.ownAnonymous')}</p>}
      <Votes suggestion={s} />
      {s.canChangeStatus && (
        <button type="button" className="btn-outline min-h-11" onClick={onChange}>
          {t('suggestions.changeStatus')}
        </button>
      )}
    </div>
  );
}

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
