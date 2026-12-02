import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { useOpenTicket, useTickets } from '@portal/api/tickets';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { PageError } from '@portal/layout/PageError';
import { portalErrorText } from '@portal/lib/errors';
import { usePortal } from '@portal/lib/session';
import { openTicketBody, TICKET_LIMITS, type TicketDraft } from '@portal/lib/tickets';
import Button from '@shared/ui/Button';
import Input from '@shared/ui/Input';
import Skeleton from '@shared/ui/Skeleton';
import Textarea from '@shared/ui/Textarea';
import PersonPicker from './PersonPicker';

type Kind = 'support' | 'report';

/** The form to open a ticket: the kind (when there is a choice), its fields, and what happens to what is written. */
export default function NewTicketPage() {
  const me = usePortal();
  if (!me.modules.tickets) return <Navigate to="/more" replace />;
  return <NewTicket />;
}

function NewTicket() {
  const t = useT();
  const query = useTickets();
  const [chosen, setChosen] = useState<Kind | null>(null);
  const canOpen = query.data?.canOpen;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1">
        <Link
          to="/tickets"
          aria-label={t('tickets.back')}
          className="-ml-2 grid h-11 w-11 shrink-0 place-items-center text-ink"
        >
          <ChevronLeft size={24} aria-hidden="true" />
        </Link>
        <h1 className="font-display text-xl font-bold text-primary dark:text-white">{t('tickets.new')}</h1>
      </div>
      {query.isPending && <Skeleton className="h-40 w-full" />}
      {query.isError && !query.data && <PageError error={query.error} retry={() => void query.refetch()} />}
      {/* Nothing can be opened now (silenced, or every kind already open): back to the list, which says what there is. */}
      {canOpen?.length === 0 && <Navigate to="/tickets" replace />}
      {canOpen && canOpen.length > 0 && (
        <>
          {canOpen.length > 1 && (
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-semibold text-ink">{t('tickets.pickType')}</legend>
              {canOpen.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={chosen === kind}
                  className={`card block min-h-11 w-full p-4 text-left ${chosen === kind ? 'border-primary ring-2 ring-primary/30' : ''}`}
                  onClick={() => setChosen(kind)}
                >
                  <span className="block font-semibold text-ink">{t(`tickets.type.${kind}`)}</span>
                  <span className="block text-sm text-ink-muted">
                    {t(kind === 'support' ? 'tickets.supportHint' : 'tickets.reportHint')}
                  </span>
                </button>
              ))}
            </fieldset>
          )}
          {(canOpen.length === 1 || chosen !== null) && (
            <TicketForm
              key={canOpen.length === 1 ? canOpen[0] : chosen}
              kind={canOpen.length === 1 ? canOpen[0]! : chosen!}
            />
          )}
        </>
      )}
    </div>
  );
}

function TicketForm({ kind }: { kind: Kind }) {
  const t = useT();
  const navigate = useNavigate();
  const open = useOpenTicket();
  const [draft, setDraft] = useState<TicketDraft>({
    type: kind,
    topic: '',
    description: '',
    person: null,
    what: '',
  });
  const body = openTicketBody(draft);
  const patch = (p: Partial<TicketDraft>) => setDraft((d) => ({ ...d, ...p }));
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (body === null || open.isPending) return;
        // The promise, not a callback of `mutate`: the stream can tell the page that the ticket opened before the
        // answer, and the list read again takes this kind out of `canOpen` (another form, or back to the list). TanStack
        // Query drops the callbacks of `mutate` of a form that left; the promise answers anyway. Its error is on the form.
        open.mutateAsync(body).then(
          (r) => navigate(`/tickets/${encodeURIComponent(r.id)}`, { replace: true }),
          () => {},
        );
      }}
    >
      {kind === 'support' ? (
        <>
          <Input
            label={t('tickets.field.topic')}
            value={draft.topic}
            maxLength={TICKET_LIMITS.topic}
            onChange={(e) => patch({ topic: e.target.value })}
          />
          <Textarea
            label={t('tickets.field.description')}
            value={draft.description}
            maxLength={TICKET_LIMITS.description}
            onChange={(e) => patch({ description: e.target.value })}
          />
        </>
      ) : (
        <>
          <PersonPicker value={draft.person} onChange={(person) => patch({ person })} />
          <Textarea
            label={t('tickets.field.what')}
            value={draft.what}
            maxLength={TICKET_LIMITS.what}
            onChange={(e) => patch({ what: e.target.value })}
          />
        </>
      )}
      <p className="text-xs text-ink-muted">{t('tickets.privacy')}</p>
      <Alert text={open.isError ? portalErrorText(open.error, t) : undefined} />
      <Button type="submit" className="min-h-11 w-full" loading={open.isPending} disabled={body === null}>
        {t('tickets.open')}
      </Button>
    </form>
  );
}
