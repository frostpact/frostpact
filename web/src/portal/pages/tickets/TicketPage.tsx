import { lazy, Suspense, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import type { PortalMe, PortalTicket } from '@api/portal';
import { useTicket } from '@portal/api/tickets';
import { useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { homePath } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import { plainText, ticketFormRows, ticketStatusKey, ticketTypeKey } from '@portal/lib/tickets';
import { ApiError } from '@shared/api/client';
import Badge from '@shared/ui/Badge';
import Conversation, { ConversationSkeleton } from '../chat/Conversation';

const TicketActions = lazy(() => import('./TicketActions'));

/** The page of one ticket, full screen like a chat: its card on top, then the conversation when there is one. */
export default function TicketPage() {
  const { id = '' } = useParams();
  const me = usePortal();
  if (me.member?.status !== 'approved') return <Navigate to="/" replace />;
  if (!me.modules.tickets) return <Navigate to={homePath(me)} replace />;
  return <OneTicket key={id} id={id} me={me} />;
}

function OneTicket({ id, me }: { id: string; me: PortalMe }) {
  const t = useT();
  const query = useTicket(id);
  const [acting, setActing] = useState(false);
  const status = query.error instanceof ApiError ? query.error.status : 0;
  // The same answer for a ticket that does not exist, one this person may not see and an address that is no ticket id.
  if (status === 400 || status === 403 || status === 404) return <Navigate to="/tickets" replace />;
  const ticket = query.data;
  const back = t('tickets.back');
  if (!ticket) {
    if (query.isError)
      return (
        <div className="mx-auto grid h-dvh max-w-lg place-items-center p-4">
          <PageError error={query.error} retry={() => void query.refetch()} />
        </div>
      );
    return <ConversationSkeleton backTo="/tickets" backLabel={back} />;
  }

  const title = `${t('tickets.number', { number: ticket.number })} · ${t(ticketTypeKey(ticket.type))}`;
  const canAct = ticket.can.close || ticket.can.claim || ticket.can.addUser;
  const header = (
    <details open={ticket.channel === null} className="bg-surface px-4 py-2">
      <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-ink">
        {t('tickets.details')}
      </summary>
      <TicketCard ticket={ticket} />
      {canAct && (
        <button type="button" className="btn-outline mt-3 min-h-11" onClick={() => setActing(true)}>
          {t('tickets.actions')}
        </button>
      )}
    </details>
  );
  const sheet = acting && (
    <Suspense fallback={null}>
      <TicketActions ticket={ticket} onClose={() => setActing(false)} />
    </Suspense>
  );

  const body =
    ticket.status === 'open' && ticket.channel !== null ? (
      <Conversation
        channel={ticket.channel}
        me={me}
        title={title}
        label={title}
        backTo="/tickets"
        backLabel={back}
        header={header}
        onGone={() => void query.refetch()}
      />
    ) : (
      <div className="mx-auto flex h-dvh max-w-lg flex-col bg-surface-page">
        <header className="flex items-center gap-1 border-b border-line bg-surface px-2 pt-[env(safe-area-inset-top)]">
          <Link
            to="/tickets"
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
          {ticket.status === 'closed' ? (
            <p className="card m-4 p-4 text-sm text-ink">
              {ticket.closeReason === null ? (
                t('tickets.closed')
              ) : (
                <ClosedReason reason={ticket.closeReason} />
              )}
            </p>
          ) : (
            <p className="m-4 text-sm text-ink-muted">{t('tickets.chatOff')}</p>
          )}
        </div>
      </div>
    );
  // The sheet keeps its place in both layouts. The stream can show the ticket closed before the answer of Close: a
  // sheet mounted again would be a new one, and TanStack Query drops the callbacks of `mutate` of the one that left
  // (going back to the list, closing the sheet).
  return (
    <>
      {body}
      {sheet}
    </>
  );
}

/** The fields and the state of a ticket, as plain text: a name or a field never goes through the markdown of the chat. */
function TicketCard({ ticket }: { ticket: PortalTicket }) {
  const t = useT();
  return (
    <div className="space-y-2 pb-2 text-sm">
      <dl className="space-y-2">
        {ticketFormRows(ticket.form).map((row) => (
          <div key={row.label}>
            <dt className="text-xs font-semibold text-ink-muted">{t(row.label)}</dt>
            <dd className="whitespace-pre-wrap break-words text-ink">
              <bdi>{plainText(row.value)}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-ink-muted">
        <WithName text={t('tickets.author', { name: NAME })} name={ticket.author} />
      </p>
      <p className="text-ink-muted">
        {ticket.claimedBy !== null ? (
          <WithName text={t('tickets.claimedBy', { name: NAME })} name={ticket.claimedBy} />
        ) : (
          t('tickets.unclaimed')
        )}
      </p>
      <Badge tone={ticket.status === 'open' ? 'success' : 'neutral'}>
        {t(ticketStatusKey(ticket.status))}
      </Badge>
    </div>
  );
}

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

function ClosedReason({ reason }: { reason: string }) {
  const t = useT();
  return <WithName text={t('tickets.closedReason', { reason: NAME })} name={reason} />;
}
