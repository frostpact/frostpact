import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useToasts } from '@shared/lib/toasts';

const ICON = { success: CheckCircle2, info: Info, warning: AlertTriangle, error: XCircle };
const TONE = {
  success: 'text-accent-500',
  info: 'text-primary-400',
  warning: 'text-amber-500',
  error: 'text-danger',
};

export function ToastHost() {
  const { toasts, dismissToast } = useToasts();
  return (
    <div className="fixed top-4 right-4 z-[100] flex flex-col gap-2 w-[360px] max-w-[calc(100vw-32px)] pointer-events-none">
      <AnimatePresence>
        {toasts.map((t) => {
          const I = ICON[t.kind];
          return (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: -8, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.18 }}
              className="card p-3 pr-9 relative pointer-events-auto flex gap-3 items-start"
            >
              <I className={`h-5 w-5 mt-0.5 shrink-0 ${TONE[t.kind]}`} />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-ink">{t.title}</div>
                {t.text && <div className="text-xs text-ink-muted mt-0.5">{t.text}</div>}
              </div>
              <button
                onClick={() => dismissToast(t.id)}
                className="absolute top-2 right-2 p-1 rounded-md text-ink-faint hover:text-ink hover:bg-surface-muted"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
export default ToastHost;
