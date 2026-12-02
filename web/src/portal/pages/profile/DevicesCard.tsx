import { useState } from 'react';
import { useSignOutOthers } from '@portal/api/mutations';
import { useDevices } from '@portal/api/queries';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import Badge from '@shared/ui/Badge';
import Button from '@shared/ui/Button';
import Modal from '@shared/ui/Modal';

/** The browsers the person is signed in on; this one is marked, the others can be signed out at once. */
export default function DevicesCard() {
  const t = useT();
  const devices = useDevices();
  const [confirming, setConfirming] = useState(false);
  const list = devices.data ?? [];
  return (
    <section className="card p-5">
      <h2 className="font-display text-base font-semibold text-ink">{t('profile.devices')}</h2>
      {devices.isError && !devices.data && (
        <div className="mt-3 space-y-2">
          <Alert text={portalErrorText(devices.error, t)} />
          <Button variant="outline" size="sm" onClick={() => void devices.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      <ul className="mt-3 space-y-2">
        {list.map((d) => (
          <li key={d.device} className="flex items-center justify-between gap-3 text-sm">
            <span className="min-w-0 text-ink">
              <span className="block truncate">{d.device}</span>
              <span className="text-xs text-ink-muted">{t('profile.lastUsed', { at: d.lastSeenAt })}</span>
            </span>
            {d.current && <Badge tone="accent">{t('profile.thisDevice')}</Badge>}
          </li>
        ))}
      </ul>
      {list.some((d) => !d.current) && (
        <Button variant="outline" className="mt-4 w-full" onClick={() => setConfirming(true)}>
          {t('profile.signOutOthers')}
        </Button>
      )}
      {confirming && <SignOutOthersDialog onClose={() => setConfirming(false)} />}
    </section>
  );
}

/** Mounted only while open, so an old error never shows up the next time. Closes on success only. */
function SignOutOthersDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const signOut = useSignOutOthers();
  return (
    <Modal
      open
      onClose={() => {
        if (!signOut.isPending) onClose();
      }}
      closeDisabled={signOut.isPending}
      title={t('profile.signOutOthers')}
      size="sm"
      footer={
        <>
          <Button variant="outline" disabled={signOut.isPending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            loading={signOut.isPending}
            onClick={() => signOut.mutate(undefined, { onSuccess: onClose })}
          >
            {t('profile.signOutOthers')}
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-muted">{t('profile.signOutOthersText')}</p>
      <Alert className="mt-3" text={signOut.error ? portalErrorText(signOut.error, t) : undefined} />
    </Modal>
  );
}
