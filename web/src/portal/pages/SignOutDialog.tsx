import { useLogout } from '@portal/api/mutations';
import { useT } from '@portal/i18n';
import { portalErrorText } from '@portal/lib/errors';
import Button from '@shared/ui/Button';
import Modal from '@shared/ui/Modal';

/** The question before Sign out for a person without Discord. Loaded only when opened. */
export default function SignOutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const logout = useLogout();
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!logout.isPending) onClose();
      }}
      closeDisabled={logout.isPending}
      title={t('more.signOutConfirmTitle')}
      size="sm"
      footer={
        <>
          <Button variant="outline" disabled={logout.isPending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button loading={logout.isPending} onClick={() => logout.mutate()}>
            {t('more.signOut')}
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-muted">{t('more.signOutConfirmText')}</p>
      {logout.error && (
        <p role="alert" className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
          {portalErrorText(logout.error, t)}
        </p>
      )}
    </Modal>
  );
}
