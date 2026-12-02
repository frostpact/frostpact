import { lazy, Suspense, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Coffee, Lightbulb, LifeBuoy, ShieldCheck } from 'lucide-react';
import { useLogout, useStaffHandoff } from '@portal/api/mutations';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { signOutNeedsConfirm } from '@portal/lib/signOut';
import { usePortal } from '@portal/lib/session';
import Button from '@shared/ui/Button';
import { PoweredBy } from '@shared/ui/PoweredBy';

const ROW = 'flex min-h-12 items-center gap-3 px-3 text-sm font-medium text-ink';

const DeleteDataDialog = lazy(() => import('./DeleteDataDialog'));
const SignOutDialog = lazy(() => import('./SignOutDialog'));

/** Tickets, suggestions, donations, Sign out and Delete my data. */
export default function MorePage() {
  const t = useT();
  const me = usePortal();
  const logout = useLogout();
  const handoff = useStaffHandoff();
  const hintId = useId();
  const [deleting, setDeleting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  return (
    <div className="space-y-4">
      <h1 className="font-display text-xl font-bold text-primary dark:text-white">{t('more.title')}</h1>
      <section className="card divide-y divide-line p-2">
        {me.modules.tickets && (
          <Link to="/tickets" className={ROW}>
            <LifeBuoy size={20} aria-hidden="true" />
            <span className="flex-1">{t('more.tickets')}</span>
            {me.tickets > 0 && (
              <span className="min-w-5 rounded-full bg-danger px-1.5 text-center text-xs font-semibold text-white">
                <span aria-hidden="true">{me.tickets}</span>
                <span className="sr-only">{t('more.ticketsUnread', { count: me.tickets })}</span>
              </span>
            )}
          </Link>
        )}
        {me.modules.suggestions && (
          <Link to="/suggestions" className={ROW}>
            <Lightbulb size={20} aria-hidden="true" />
            <span className="flex-1">{t('more.suggestions')}</span>
          </Link>
        )}
        <Link to="/donations" className={ROW}>
          <Coffee size={20} aria-hidden="true" />
          <span className="flex-1">{t('more.donations')}</span>
        </Link>
        {me.panelUrl !== null && (
          <button
            type="button"
            className={`${ROW} w-full text-left disabled:cursor-wait disabled:opacity-60`}
            disabled={handoff.isPending}
            aria-describedby={hintId}
            onClick={() => handoff.mutate()}
          >
            <ShieldCheck size={20} aria-hidden="true" />
            <span className="flex-1">
              <span className="block">{t('more.staffPanel')}</span>
              {/* Seen under the name, read as the description of the button. */}
              <span id={hintId} aria-hidden="true" className="block text-xs font-normal text-ink-muted">
                {t('more.staffPanelHint')}
              </span>
            </span>
          </button>
        )}
      </section>
      <Alert text={handoff.error ? portalErrorText(handoff.error, t) : undefined} />
      <section className="card space-y-3 p-5">
        <Button
          variant="outline"
          className="w-full"
          loading={logout.isPending}
          onClick={() => (signOutNeedsConfirm(me) ? setSigningOut(true) : logout.mutate())}
        >
          {t('more.signOut')}
        </Button>
        <Alert text={logout.error ? portalErrorText(logout.error, t) : undefined} />
        <Button variant="ghost" className="w-full text-danger" onClick={() => setDeleting(true)}>
          {t('more.deleteData')}
        </Button>
      </section>
      <PoweredBy
        className="px-1 pb-2 text-center"
        poweredBy={t('attribution.poweredBy')}
        source={t('attribution.source')}
        license={t('attribution.license')}
        newTab={t('attribution.newTab')}
      />
      {signingOut && (
        <Suspense fallback={null}>
          <SignOutDialog open onClose={() => setSigningOut(false)} />
        </Suspense>
      )}
      {deleting && (
        <Suspense fallback={null}>
          <DeleteDataDialog open onClose={() => setDeleting(false)} />
        </Suspense>
      )}
    </div>
  );
}
