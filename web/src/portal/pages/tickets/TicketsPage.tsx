import { Link, Navigate } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useTickets } from '@portal/api/tickets';
import { useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { ticketRoleKey, ticketStatusKey, ticketTypeKey } from '@portal/lib/tickets';
import { usePortal } from '@portal/lib/session';
import Badge from '@shared/ui/Badge';
import Skeleton from '@shared/ui/Skeleton';

/** The tickets of the person, with a dot on the ones that have new messages. */
export default function TicketsPage() {
  const me = usePortal();
  if (!me.modules.tickets) return <Navigate to="/more" replace />;
  return <TicketList />;
}

function TicketList() {
  const t = useT();
  const query = useTickets();
  const data = query.data;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="font-display text-xl font-bold text-primary dark:text-white">{t('tickets.title')}</h1>
        {data && data.canOpen.length > 0 && (
          <Link to="/tickets/new" className="btn-primary min-h-11">
            <Plus size={16} aria-hidden="true" />
            {t('tickets.new')}
          </Link>
        )}
      </div>
      {query.isPending && <Skeleton className="h-40 w-full" />}
      {query.isError && !data && <PageError error={query.error} retry={() => void query.refetch()} />}
      {data && data.tickets.length === 0 && (
        <p className="card p-5 text-sm text-ink-muted">{t('tickets.empty')}</p>
      )}
      {data && data.tickets.length > 0 && (
        <ul className="card divide-y divide-line overflow-hidden">
          {data.tickets.map((ticket) => (
            <li key={ticket.id}>
              <Link
                to={`/tickets/${encodeURIComponent(ticket.id)}`}
                className="flex min-h-14 items-center gap-3 px-4 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-ink">
                      {t('tickets.number', { number: ticket.number })}
                    </span>
                    <span className="text-sm text-ink">{t(ticketTypeKey(ticket.type))}</span>
                    <Badge tone={ticket.status === 'open' ? 'success' : 'neutral'}>
                      {t(ticketStatusKey(ticket.status))}
                    </Badge>
                  </span>
                  <span className="text-xs text-ink-muted">{t(ticketRoleKey(ticket.role))}</span>
                </span>
                {ticket.unread > 0 && (
                  <span
                    role="img"
                    aria-label={t('tickets.unread', { count: ticket.unread })}
                    className="h-3 w-3 shrink-0 rounded-full bg-accent"
                  />
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
