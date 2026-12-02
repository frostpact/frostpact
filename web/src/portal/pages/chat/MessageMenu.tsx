import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Languages, MessageSquareReply, Pencil, Trash2, VolumeX } from 'lucide-react';
import { useT } from '@portal/i18n';
import { useFocusTrap } from '@portal/lib/focusTrap';

/** A sheet from the bottom of the screen; Escape and a tap outside close it, Tab stays inside. */
export function BottomSheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A control inside that already used the key (it closed its own list) has handled it.
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  // The sheet takes the focus and gives it back to what had it.
  useEffect(() => {
    const before = document.activeElement;
    ref.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
  useFocusTrap(ref);
  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-primary-900/40"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      // The message under the sheet (React sends events up through the portal) must not start a long press from it.
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerCancel={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-line bg-surface p-2 shadow-pop outline-none"
        style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export interface MenuActions {
  canReply: boolean;
  canEdit: boolean;
  canDelete: boolean;
  /** Delete of a message of someone else (the confirmation names them). */
  deleteName: string | null;
  canSilence: boolean;
  canTranslate: boolean;
}

const ROW =
  'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-base hover:bg-surface-muted';

/** What can be done with a message: reply, translate, edit, delete (with a confirmation), silence the author. */
export default function MessageMenu({
  actions,
  onClose,
  onReply,
  onTranslate,
  onEdit,
  onDelete,
  onSilence,
}: {
  actions: MenuActions;
  onClose: () => void;
  onReply: () => void;
  onTranslate: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onSilence: () => void;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  // Each action closes the sheet first, so the page gets the focus back.
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  if (confirming) {
    return (
      <BottomSheet title={t('chat.delete')} onClose={onClose}>
        <p className="px-3 py-3 text-sm text-ink">
          {actions.deleteName === null
            ? t('chat.deleteConfirm')
            : t('chat.deleteOthers', { name: actions.deleteName })}
        </p>
        <div className="flex gap-2 px-3 pb-2">
          <button type="button" className="btn-outline flex-1" onClick={onClose}>
            {t('chat.cancel')}
          </button>
          <button type="button" className="btn-danger flex-1" onClick={run(onDelete)}>
            {t('chat.delete')}
          </button>
        </div>
      </BottomSheet>
    );
  }
  return (
    <BottomSheet title={t('chat.messageActions')} onClose={onClose}>
      {actions.canReply && (
        <button type="button" className={ROW} onClick={run(onReply)}>
          <MessageSquareReply size={20} aria-hidden="true" />
          {t('chat.reply')}
        </button>
      )}
      {actions.canTranslate && (
        <button type="button" className={ROW} onClick={run(onTranslate)}>
          <Languages size={20} aria-hidden="true" />
          {t('chat.translate')}
        </button>
      )}
      {actions.canEdit && (
        <button type="button" className={ROW} onClick={run(onEdit)}>
          <Pencil size={20} aria-hidden="true" />
          {t('chat.edit')}
        </button>
      )}
      {actions.canDelete && (
        <button type="button" className={`${ROW} text-danger`} onClick={() => setConfirming(true)}>
          <Trash2 size={20} aria-hidden="true" />
          {t('chat.delete')}
        </button>
      )}
      {actions.canSilence && (
        <button type="button" className={ROW} onClick={run(onSilence)}>
          <VolumeX size={20} aria-hidden="true" />
          {t('chat.silence')}
        </button>
      )}
    </BottomSheet>
  );
}
