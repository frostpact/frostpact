import { Navigate } from 'react-router-dom';
import { useGiftCodes } from '@portal/api/queries';
import { useLanguage, useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { giftStatusKey, GIFT_STATUS_TONE, relativeTime } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import Badge from '@shared/ui/Badge';
import { Skeleton } from '@shared/ui/Skeleton';

/** The gift codes of the last days and the result for each of the person's accounts. */
export default function GiftCodesPage() {
  const t = useT();
  const language = useLanguage();
  const me = usePortal();
  const query = useGiftCodes(me.modules.giftcodes);
  // The module is off: there is no such page (the bar has no entry for it either).
  if (!me.modules.giftcodes) return <Navigate to="/profile" replace />;
  const data = query.data;
  // oxlint-disable-next-line react/purity -- the date only decides what to show now; a re-render may recompute it
  const now = new Date();
  return (
    <div className="space-y-4">
      <h1 className="font-display text-xl font-bold text-primary dark:text-white">{t('giftcodes.title')}</h1>
      {query.isPending && <Skeleton className="h-28 w-full" />}
      {query.isError && !data && <PageError error={query.error} retry={() => void query.refetch()} />}
      {data?.paused && (
        <p role="status" className="rounded-lg bg-warning px-3 py-2 text-sm text-amber-800">
          {t('giftcodes.paused')}
        </p>
      )}
      {data && data.codes.length === 0 && (
        <p className="card p-5 text-sm text-ink-muted">{t('giftcodes.empty')}</p>
      )}
      {data?.codes.map((c) => (
        <section key={c.code} className="card p-4">
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-mono text-base font-semibold break-all text-ink">{c.code}</span>
            <time dateTime={c.firstSeenAt} className="shrink-0 text-xs text-ink-muted">
              {relativeTime(c.firstSeenAt, now, language)}
            </time>
          </div>
          {c.accounts.length === 0 ? (
            <p className="mt-2 text-sm text-ink-muted">{t('giftcodes.noResult')}</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {c.accounts.map((a) => (
                <li key={a.fid} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate text-ink">{a.nickname}</span>
                  <Badge tone={GIFT_STATUS_TONE[a.status]}>{t(giftStatusKey(a.status))}</Badge>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
