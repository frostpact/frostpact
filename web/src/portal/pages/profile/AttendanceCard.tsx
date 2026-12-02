import type { PortalProfile } from '@api/portal';
import { useMemo, useState } from 'react';
import { useLanguage, useT } from '@portal/i18n';
import { DOT_STYLE, dotKey, fmtRate } from '@portal/lib/present';
import { historyRows } from '@portal/lib/profileView';
import clsx from 'clsx';

type Attendance = NonNullable<PortalProfile['attendance']>;

/** The rate of the last 30 days and a dot for each of the last events (the page hides the card without data). */
export default function AttendanceCard({ attendance }: { attendance: Attendance }) {
  const t = useT();
  const language = useLanguage();
  const [all, setAll] = useState(false);
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: 'medium' }), [language]);
  const rows = historyRows(attendance.dots, all ? null : 10);
  return (
    <section className="card p-5">
      <h2 className="font-display text-base font-semibold text-ink">{t('profile.attendance')}</h2>
      {attendance.rate30 !== null && (
        <p className="mt-1 text-sm text-ink-muted">
          {t('profile.attendance30', { rate: fmtRate(attendance.rate30) })}
        </p>
      )}
      {attendance.rate8w !== null && (
        <p className="mt-1 text-sm text-ink-muted">
          {t('profile.attendance8w', { rate: fmtRate(attendance.rate8w) })}
        </p>
      )}
      {attendance.dots.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2">
          {attendance.dots.map((d) => (
            <li key={`${d.name}-${d.startsAt}`} title={`${d.name}: ${t(dotKey(d.state))}`} className="flex">
              <span
                className={clsx('h-3.5 w-3.5 rounded-full', DOT_STYLE[d.state] ?? DOT_STYLE.noanswer)}
                aria-hidden="true"
              />
              <span className="sr-only">{`${d.name}: ${t(dotKey(d.state))}`}</span>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (
        <ul className="mt-3 divide-y divide-line text-sm">
          {rows.map((d) => (
            <li key={`${d.name}-${d.startsAt}`} className="flex items-center justify-between gap-3 py-1.5">
              <span className="min-w-0">
                <span className="block truncate text-ink">{d.name}</span>
                <span className="text-xs text-ink-muted">{dateFormat.format(new Date(d.startsAt))}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-ink-muted">
                <span
                  className={clsx('h-2.5 w-2.5 rounded-full', DOT_STYLE[d.state] ?? DOT_STYLE.noanswer)}
                  aria-hidden="true"
                />
                {t(dotKey(d.state))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!all && attendance.dots.length > 10 && (
        <button type="button" className="btn-ghost mt-2" onClick={() => setAll(true)}>
          {t('profile.historyAll')}
        </button>
      )}
    </section>
  );
}
