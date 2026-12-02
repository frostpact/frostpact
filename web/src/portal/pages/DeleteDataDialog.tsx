import { useState } from 'react';
import { useDeleteMe } from '@portal/api/mutations';
import { useT } from '@portal/i18n';
import { portalErrorText } from '@portal/lib/errors';
import Button from '@shared/ui/Button';
import Input from '@shared/ui/Input';
import Modal from '@shared/ui/Modal';

/** "Delete my data": the person types DELETE; the session ends with the data. Loaded only when opened. */
export default function DeleteDataDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const [word, setWord] = useState('');
  const remove = useDeleteMe();
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!remove.isPending) onClose();
      }}
      closeDisabled={remove.isPending}
      title={t('more.deleteData')}
      size="sm"
      footer={
        <>
          <Button variant="outline" disabled={remove.isPending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            disabled={word !== 'DELETE'}
            onClick={() => remove.mutate()}
          >
            {t('more.deleteData')}
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-muted">{t('more.deleteText')}</p>
      <Input
        className="mt-4"
        label={t('more.deleteLabel')}
        placeholder="DELETE"
        autoComplete="off"
        autoCapitalize="characters"
        value={word}
        onChange={(e) => setWord(e.target.value)}
      />
      {remove.error && (
        <p role="alert" className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
          {portalErrorText(remove.error, t)}
        </p>
      )}
    </Modal>
  );
}
