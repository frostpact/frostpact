import { useId } from 'react';
import type { PortalNames } from '@api/portal';
import { useDonations } from '@portal/api/donations';
import { useLanguage, useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { goalWidth, monthName, moneyText } from '@portal/lib/donations';
import Markdown from '@portal/lib/MarkdownText';
import { relativeTime } from '@portal/lib/present';
import Skeleton from '@shared/ui/Skeleton';

// The description is the panel's markdown: no mention in it can be named here.
const NO_NAMES: PortalNames = { users: {}, roles: {}, channels: {} };

/** The panel of #donations, the goal of the month and the last supporters. */
export default function DonationsPage() {
  const t = useT();
  const language = useLanguage();
  const query = useDonations();
  const data = query.data;
  const goalHeading = useId();
  // oxlint-disable-next-line react/purity -- the date only decides what to show now; a re-render may recompute it
  const now = new Date();
  return (
    <div className="space-y-4">
      <h1 className="font-display text-xl font-bold text-primary dark:text-white">{t('donations.title')}</h1>
      {query.isPending && <Skeleton className="h-40 w-full" />}
      {query.isError && !data && <PageError error={query.error} retry={() => void query.refetch()} />}
      {data && (
        <>
          <section className="card space-y-3 p-5">
            <div className="whitespace-pre-wrap break-words text-sm text-ink">
              <Markdown content={data.description} names={NO_NAMES} />
            </div>
            {data.monthlyCosts && (
              <div>
                <h2 className="text-sm font-semibold text-ink">{t('donations.costs')}</h2>
                <div className="whitespace-pre-wrap break-words text-sm text-ink-muted">
                  <Markdown content={data.monthlyCosts} names={NO_NAMES} />
                </div>
              </div>
            )}
            {data.links.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {data.links.map((l) => (
                  <li key={l.url}>
                    <a
                      href={l.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t('donations.opensNew', { label: l.label })}
                      className={
                        l.kofi
                          ? 'inline-flex min-h-11 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-white'
                          : 'inline-flex min-h-11 items-center rounded-lg border border-line px-4 text-sm font-medium text-ink'
                      }
                    >
                      <bdi>{l.label}</bdi>
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-ink-muted">{t('donations.countries')}</p>
          </section>
          {data.goal && (
            <section className="card space-y-2 p-5">
              <h2 id={goalHeading} className="text-sm font-semibold text-ink">
                {t('donations.goal', { month: monthName(data.goal.month, language) })}
              </h2>
              {/* Named by its heading: "Goal of <month>". */}
              <div
                role="progressbar"
                aria-labelledby={goalHeading}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={goalWidth(data.goal.percent)}
                aria-valuetext={t('donations.progress', {
                  total: moneyText(data.goal.total, language),
                  amount: moneyText(data.goal.amount, language),
                  currency: data.goal.currency,
                })}
                className="h-3 overflow-hidden rounded-full bg-surface-muted"
              >
                <div className="h-full bg-primary" style={{ width: `${goalWidth(data.goal.percent)}%` }} />
              </div>
              <p className="text-sm text-ink-muted">
                {t('donations.progress', {
                  total: moneyText(data.goal.total, language),
                  amount: moneyText(data.goal.amount, language),
                  currency: data.goal.currency,
                })}
              </p>
            </section>
          )}
          <section className="card space-y-3 p-5">
            <h2 className="text-sm font-semibold text-ink">{t('donations.supporters')}</h2>
            {data.supporters.length === 0 ? (
              <p className="text-sm text-ink-muted">{t('donations.none')}</p>
            ) : (
              <ul className="space-y-3">
                {data.supporters.map((s, i) => {
                  const what =
                    s.kind === 'subscription'
                      ? t('donations.monthly')
                      : s.coffees !== null
                        ? t('donations.coffees', { count: s.coffees })
                        : null;
                  return (
                    <li key={`${s.at}-${i}`} className="text-sm">
                      <p className="font-medium text-ink">
                        <bdi>{s.name ?? t('donations.anonymous')}</bdi>
                        {what && <span className="font-normal text-ink-muted"> · {what}</span>}
                      </p>
                      {s.message && (
                        <p className="break-words text-ink">
                          &ldquo;<bdi>{s.message}</bdi>&rdquo;
                        </p>
                      )}
                      <time dateTime={s.at} className="text-xs text-ink-muted">
                        {relativeTime(s.at, now, language)}
                      </time>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
