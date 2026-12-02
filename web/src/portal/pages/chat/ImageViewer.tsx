import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useT } from '@portal/i18n';
import { useFocusTrap } from '@portal/lib/focusTrap';

/**
 * An image at full size over the page; Escape, the background or the button close it. It takes the focus, keeps Tab
 * inside and gives the focus back on closing. Its events stop here: a message under it (React sends them up through the portal) must not read a
 * long press or a right click on the viewer as its own, and the browser keeps its menu for the image.
 */
export default function ImageViewer({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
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
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/90 p-4 outline-none"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerCancel={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label={t('image.close')}
        className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 rounded-full bg-black/50 p-2 text-white"
        onClick={onClose}
      >
        <X size={24} aria-hidden="true" />
      </button>
      <img src={src} alt={alt} className="max-h-full max-w-full object-contain" />
    </div>,
    document.body,
  );
}
