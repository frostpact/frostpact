import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Plus } from 'lucide-react';
import type { PortalSuggestionStatus, PortalSuggestionSummary } from '@api/portal';
import { useSuggestions } from '@portal/api/suggestions';
import { useLanguage, useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { relativeTime } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import { suggestionStatusKey, suggestionStatusTone, type SuggestionFilters } from '@portal/lib/suggestions';
import { plainText } from '@portal/lib/tickets';
import Badge from '@shared/ui/Badge';
import Button from '@shared/ui/Button';
import Select from '@shared/ui/Select';
import Skeleton from '@shared/ui/Skeleton';

const STATUSES: PortalSuggestionStatus[] = ['open', 'under_review', 'accepted', 'rejected', 'done'];

/** The suggestions of the forum, newest first, with a filter by status and by alliance. */
export default function SuggestionsPage() {
  const me = usePortal();
  if (!me.modules.suggestions) return <Navigate to="/more" replace />;
  return <SuggestionList />;
}

function SuggestionList() {
  const t = useT();
  const [filters, setFilters] = useState<SuggestionFilters>({ status: null, alliance: null });
  const query = useSuggestions(filters);
  const pages = query.data?.pages;
  const first = pages?.[0];
  const items = pages?.flatMap((p) => p.suggestions) ?? [];
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <h1 className="font-display text-xl font-bold text-primary dark:text-white">
          {t('suggestions.title')}
        </h1>
        {first?.canPost && (
          <div className="text-right">
            <Link to="/suggestions/new" className="btn-primary min-h-11">
              <Plus size={16} aria-hidden="true" />
              {t('suggestions.new')}
            </Link>
            <p className="mt-1 text-xs text-ink-muted">{t('suggestions.limit')}</p>
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Select
          label={t('suggestions.filterStatus')}
          value={filters.status ?? ''}
          options={[
            { value: '', label: t('suggestions.all') },
            ...STATUSES.map((s) => ({ value: s, label: t(suggestionStatusKey(s)) })),
          ]}
          onChange={(e) =>
            setFilters((f) => ({ ...f, status: (e.target.value || null) as PortalSuggestionStatus | null }))
          }
        />
        <Select
          label={t('suggestions.filterAlliance')}
          value={filters.alliance ?? ''}
          options={[
            { value: '', label: t('suggestions.all') },
            ...(first?.alliances ?? []).map((a) => ({ value: a.id, label: plainText(a.tag) })),
          ]}
          onChange={(e) => setFilters((f) => ({ ...f, alliance: e.target.value || null }))}
        />
      </div>
      {query.isPending && <Skeleton className="h-40 w-full" />}
      {query.isError && !pages && <PageError error={query.error} retry={() => void query.refetch()} />}
      {pages && items.length === 0 && (
        <p className="card p-5 text-sm text-ink-muted">{t('suggestions.empty')}</p>
      )}
      {items.length > 0 && (
        <ul
          aria-busy={query.isPlaceholderData}
          className={`card divide-y divide-line overflow-hidden ${query.isPlaceholderData ? 'opacity-60' : ''}`}
        >
          {items.map((s) => (
            <li key={s.id}>
              <Row suggestion={s} />
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <Button
          variant="outline"
          className="min-h-11 w-full"
          loading={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t('suggestions.more')}
        </Button>
      )}
    </div>
  );
}

function Row({ suggestion: s }: { suggestion: PortalSuggestionSummary }) {
  const t = useT();
  const language = useLanguage();
  // oxlint-disable-next-line react/purity -- the date only decides what to show now; a re-render may recompute it
  const now = new Date();
  return (
    <Link to={`/suggestions/${encodeURIComponent(s.id)}`} className="block min-h-14 space-y-1 px-4 py-3">
      <span className="block break-words font-semibold text-ink">
        <bdi>{plainText(s.title)}</bdi>
      </span>
      <span className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        <Badge tone={suggestionStatusTone(s.status)}>{t(suggestionStatusKey(s.status))}</Badge>
        {s.allianceTag !== null && (
          <span className="rounded bg-surface-muted px-1.5 py-0.5">
            <bdi>{plainText(s.allianceTag)}</bdi>
          </span>
        )}
        <span>
          <span className="sr-only">
            {`${t('suggestions.up', { count: s.up })}, ${t('suggestions.down', { count: s.down })}`}
          </span>
          <span aria-hidden="true" className="inline-flex gap-1">
            <span className={s.myVote === 1 ? 'font-bold text-primary dark:text-white' : ''}>👍 {s.up}</span>
            <span>·</span>
            <span className={s.myVote === -1 ? 'font-bold text-primary dark:text-white' : ''}>
              👎 {s.down}
            </span>
          </span>
        </span>
        <time dateTime={s.createdAt}>{relativeTime(s.createdAt, now, language)}</time>
      </span>
    </Link>
  );
}
