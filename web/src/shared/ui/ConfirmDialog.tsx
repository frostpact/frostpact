import { AlertTriangle, HelpCircle } from 'lucide-react';
import clsx from 'clsx';
import { Modal } from './Modal';

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  text: string;
  confirmLabel?: string;
  danger?: boolean;
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  text,
  confirmLabel = 'Confirm',
  danger,
}: ConfirmDialogProps) {
  const Icon = danger ? AlertTriangle : HelpCircle;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={danger ? 'btn-danger' : 'btn-primary'}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="flex gap-4 items-start">
        <div
          className={clsx(
            'h-10 w-10 shrink-0 rounded-xl flex items-center justify-center',
            danger ? 'bg-danger/10 text-danger' : 'bg-primary-50 text-primary-600',
          )}
        >
          <Icon className="h-5 w-5" />
        </div>
        <p className="text-sm text-ink-muted leading-relaxed pt-1.5">{text}</p>
      </div>
    </Modal>
  );
}
export default ConfirmDialog;
