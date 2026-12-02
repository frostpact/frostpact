import { Bell, Hash, Megaphone } from 'lucide-react';
import type { Alliance, Occurrence } from '@api/admin';
import { recurrenceText } from '@admin/domain';
import { fmtDateTime, fmtRelative, fmtTime } from '@shared/lib/format';
import { brand, brandAvatar } from '@shared/lib/brand';
import {
  announcedAt,
  buildRecurrence,
  postLabel,
  postLine,
  toAnchor,
  type EditorForm,
} from './EventEditorModel';

/**
 * Live preview of what the bot posts (render.ts): the announcement with its buttons, then the reminders. `upcoming`:
 * the occurrences of the event being edited, none for a new one.
 */
export function EventEditorPreview({
  form,
  alliance,
  channel,
  upcoming,
}: {
  form: EditorForm;
  alliance: Alliance | undefined;
  channel: string;
  upcoming: readonly Occurrence[];
}) {
  const anchor = toAnchor(form.date, form.time);
  const title = `${form.emoji.trim()} ${form.name.trim() || 'Event name'}`.trim();
  const role = alliance ? `@${alliance.tag}` : '@every alliance';
  const reminders = [...form.reminders].sort((a, b) => b - a);
  const options = form.options.map((o) => o.trim()).filter(Boolean);
  const ahead = Number(form.postAhead);
  const postAt = anchor && Number.isFinite(ahead) ? new Date(anchor.getTime() - ahead * 3_600_000) : null;
  const duration = Number(form.duration);

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="font-display text-sm font-semibold text-ink">Live preview</h2>
        <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
          <Hash className="h-3.5 w-3.5" />
          {channel.replace(/^#/, '')}
        </span>
      </div>
      <div className="space-y-5 p-4">
        <section aria-label="Announcement">
          <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
            <Megaphone className="h-3.5 w-3.5" />
            Announcement
          </p>
          <div className="flex gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary font-display text-xs font-bold text-accent">
              {brandAvatar(brand())}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm">
                <span className="font-semibold text-ink">{brand()} Bot</span>{' '}
                <span className="rounded bg-accent-50 px-1 text-[10px] font-semibold uppercase text-primary">
                  Bot
                </span>{' '}
                <span className="text-xs text-ink-faint">{postLabel(postAt)}</span>
              </p>
              <div className="mt-1.5 overflow-hidden rounded-lg border border-line border-l-4 border-l-accent bg-surface-muted p-3 pr-4">
                <p className="break-words font-display text-[15px] font-semibold text-ink">{title}</p>
                <p className="mt-1.5 text-[13px] text-ink">
                  🕒{' '}
                  {anchor ? (
                    <>
                      {fmtDateTime(anchor)} <span className="text-ink-muted">· {fmtRelative(anchor)}</span>
                    </>
                  ) : (
                    <span className="text-ink-faint">Pick a date and a time</span>
                  )}
                </p>
                <p className="text-[13px] text-ink">
                  ⏱️ {Number.isFinite(duration) && duration > 0 ? `${duration} min` : '—'}
                </p>
                {anchor && (
                  <p className="mt-1.5 text-xs text-ink-muted">
                    {recurrenceText(buildRecurrence(form), anchor.toISOString())}
                  </p>
                )}
                {options.length > 0 && (
                  <dl className="mt-2 grid grid-cols-3 gap-2 text-[13px]">
                    {options.map((o, i) => (
                      <div key={`${o}-${i}`}>
                        <dt className="text-[11px] font-semibold text-ink-muted">{o}</dt>
                        <dd className="text-ink">0</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <p className="mt-2.5 text-[11px] text-ink-faint">Event · times are shown in your time zone</p>
              </div>
              {options.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {options.map((o, i) => (
                    <span key={`${o}-${i}`} className="btn-outline btn-sm pointer-events-none min-w-[3.5rem]">
                      {o}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-xs text-ink-faint">No answer buttons.</p>
              )}
            </div>
          </div>
        </section>

        <section aria-label="Reminders">
          <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
            <Bell className="h-3.5 w-3.5" />
            Reminders
          </p>
          {reminders.length === 0 ? (
            <p className="text-xs text-ink-faint">No reminders. The bot only posts the announcement.</p>
          ) : (
            <ul className="space-y-1.5">
              {reminders.map((m) => (
                <li key={m} className="rounded-xl bg-surface-muted px-3 py-2 text-[13px] text-ink">
                  {m === 0
                    ? `🔔 ${title} is starting now!`
                    : `⏰ ${title} starts in ${m} min${anchor ? ` (${fmtTime(anchor)})` : ''}.`}
                  {form.mentionRole && (
                    <>
                      {' '}
                      <span className="rounded bg-accent-50 px-1 font-medium text-accent-700">{role}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="text-xs text-ink-muted">{postLine(postAt, announcedAt(upcoming, anchor))}</p>
      </div>
    </div>
  );
}
export default EventEditorPreview;
