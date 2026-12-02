/** Attendance tab of the member page: the rates, then every ended event of the last 8 weeks that counts, newest first. */
import { CalendarDays } from 'lucide-react';
import type { AttendanceDot as Dot, MemberDetail } from '@api/admin';
import { ATTENDANCE_LABEL, AttendanceDot, AttendanceLegend, AttendanceRate } from '@admin/domain';
import { RouteLink } from '@admin/layout/RouteLink';
import { to } from '@admin/routes';
import { fmtRelative, fmtTime, fmtWeekday } from '@shared/lib/format';
import { Card, DataTable, EmptyState, type Column } from '@shared/ui';

export default function MemberDetailAttendance({ detail }: { detail: MemberDetail }) {
  const { dots, rate30, rate8w } = detail.attendance;
  const counted = detail.row.member.approvedAt !== null;
  const rows = [...dots].reverse();

  const columns: Column<Dot>[] = [
    {
      key: 'event',
      header: 'Event',
      render: (o) => (
        <RouteLink
          to={to('/events/:id/occurrences/:occurrenceId', { id: o.eventId, occurrenceId: o.occurrenceId })}
          className="inline-flex min-w-0 items-center gap-2 font-medium text-ink hover:text-primary hover:underline"
        >
          <span className="truncate">{o.eventName}</span>
        </RouteLink>
      ),
    },
    {
      key: 'date',
      header: 'Date',
      sortValue: (o) => o.startsAt,
      render: (o) => (
        <span className="whitespace-nowrap">
          <span className="text-ink">{fmtWeekday(o.startsAt)}</span>
          <span className="block text-xs text-ink-muted">
            {fmtTime(o.startsAt)} · {fmtRelative(o.startsAt)}
          </span>
        </span>
      ),
    },
    {
      key: 'answer',
      header: 'Attendance',
      render: (o) => (
        <span className="inline-flex items-center gap-2">
          <AttendanceDot state={o.state} title={ATTENDANCE_LABEL[o.state]} />
          <span className="text-ink">{ATTENDANCE_LABEL[o.state]}</span>
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <Card
        title="Attendance"
        subtitle="From the answers to the event posts, until the staff marks attendance."
      >
        <div className="grid grid-cols-2 gap-4">
          {[
            { label: 'Last 30 days', value: rate30 },
            { label: 'Last 8 weeks', value: rate8w },
          ].map((r) => (
            <div key={r.label} className="min-w-0">
              <div className="truncate text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
                {r.label}
              </div>
              <div className="mt-1.5">
                <AttendanceRate value={r.value} />
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 border-t border-line pt-3">
          <AttendanceLegend compact />
        </div>
      </Card>

      {rows.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={CalendarDays}
            title="No events yet"
            text={
              counted
                ? 'No event of the alliance has ended in the last 8 weeks since this member joined.'
                : 'Attendance counts from the day the member is approved.'
            }
          />
        </div>
      ) : (
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={(o) => o.occurrenceId}
          pageSize={15}
          initialSort={{ key: 'date', dir: 'desc' }}
        />
      )}
    </div>
  );
}
