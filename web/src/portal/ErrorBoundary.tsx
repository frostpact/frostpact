import type { ReactNode } from 'react';
import SharedErrorBoundary from '@shared/ui/ErrorBoundary';
import { t } from './i18n';
import { Wordmark } from './layout/TopBar';

function Fallback() {
  return (
    <div data-error-boundary className="min-h-screen grid place-items-center bg-surface-page p-6">
      <div className="card w-full max-w-md p-8 text-center">
        <div className="mb-4 flex justify-center">
          <Wordmark size={28} />
        </div>
        <h1 className="font-display text-xl font-bold text-primary">{t('error.boundaryTitle')}</h1>
        <p className="mt-2 text-sm text-ink-muted">{t('error.boundaryText')}</p>
        <div className="mt-6 flex justify-center gap-3">
          <button type="button" className="btn-outline" onClick={() => location.reload()}>
            {t('common.reload')}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              location.href = '/portal/';
            }}
          >
            {t('common.backHome')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A page that crashes shows a message in the language of the person (the logic is in @shared/ui/ErrorBoundary). */
export default function ErrorBoundary({ children }: { children: ReactNode }) {
  return <SharedErrorBoundary fallback={() => <Fallback />}>{children}</SharedErrorBoundary>;
}
