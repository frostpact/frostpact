import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, UserCheck, XCircle } from 'lucide-react';
import type { PortalPersonPick, PortalTicket } from '@api/portal';
import { useAddTicketUser, useClaimTicket, useCloseTicket } from '@portal/api/tickets';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { TICKET_LIMITS } from '@portal/lib/tickets';
import Button from '@shared/ui/Button';
import Textarea from '@shared/ui/Textarea';
import { BottomSheet } from '../chat/MessageMenu';
import PersonPicker from './PersonPicker';

const ROW =
  'flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-ink hover:bg-surface-muted';

type View = 'menu' | 'add' | 'close';

/** Claim, Add user and Close of a ticket, each only when the server says the person may (`can`). */
export default function TicketActions({ ticket, onClose }: { ticket: PortalTicket; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const claim = useClaimTicket(ticket.id);
  const addUser = useAddTicketUser(ticket.id);
  const close = useCloseTicket(ticket.id);
  const [view, setView] = useState<View>('menu');
  const [person, setPerson] = useState<PortalPersonPick | null>(null);
  const [reason, setReason] = useState('');
  const goTo = (next: View) => {
    for (const m of [claim, addUser, close]) m.reset();
    setView(next);
  };
  const error = [claim, addUser, close].find((m) => m.isError)?.error;
  const reasonOk = reason.trim().length >= 1 && reason.trim().length <= TICKET_LIMITS.reason;

  const title =
    view === 'add'
      ? t('tickets.addTitle')
      : view === 'close'
        ? t('tickets.closeTitle')
        : t('tickets.actions');
  return (
    <BottomSheet title={title} onClose={onClose}>
      {view === 'menu' && (
        <>
          {ticket.can.claim && (
            <button
              type="button"
              className={ROW}
              disabled={claim.isPending}
              onClick={() => claim.mutate({}, { onSuccess: onClose })}
            >
              <UserCheck size={20} aria-hidden="true" />
              {t('tickets.claim')}
            </button>
          )}
          {ticket.can.addUser && (
            <button type="button" className={ROW} onClick={() => goTo('add')}>
              <Plus size={20} aria-hidden="true" />
              {t('tickets.addUser')}
            </button>
          )}
          {ticket.can.close && (
            <button type="button" className={`${ROW} text-danger`} onClick={() => goTo('close')}>
              <XCircle size={20} aria-hidden="true" />
              {t('tickets.close')}
            </button>
          )}
        </>
      )}
      {view === 'add' && (
        <div className="space-y-3 p-3">
          <PersonPicker value={person} onChange={setPerson} />
          <Button
            className="min-h-11 w-full"
            loading={addUser.isPending}
            disabled={person === null}
            onClick={() => person && addUser.mutate({ person: person.token }, { onSuccess: onClose })}
          >
            {t('tickets.add')}
          </Button>
          <Button variant="outline" className="min-h-11 w-full" onClick={() => goTo('menu')}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
      {view === 'close' && (
        <div className="space-y-3 p-3">
          <Textarea
            label={t('tickets.reasonLabel')}
            value={reason}
            maxLength={TICKET_LIMITS.reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button
            variant="danger"
            className="min-h-11 w-full"
            loading={close.isPending}
            disabled={!reasonOk}
            onClick={() =>
              close.mutate(
                { reason: reason.trim() },
                { onSuccess: () => navigate('/tickets', { replace: true }) },
              )
            }
          >
            {t('tickets.closeTitle')}
          </Button>
          <Button variant="outline" className="min-h-11 w-full" onClick={() => goTo('menu')}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
      <Alert text={error ? portalErrorText(error, t) : undefined} className="mx-3 mb-2" />
    </BottomSheet>
  );
}
