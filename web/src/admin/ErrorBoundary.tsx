import type { ReactNode } from 'react';
import SharedErrorBoundary from '@shared/ui/ErrorBoundary';
import { underBase } from '@shared/basePath';

function Fallback() {
  return (
    <div data-error-boundary className="min-h-screen grid place-items-center bg-surface-page p-6">
      <div className="card max-w-md w-full p-8 text-center">
        <div className="mx-auto mb-4 h-14 w-14 rounded-xl bg-primary grid place-items-center text-2xl font-display font-extrabold text-accent">
          e
        </div>
        <h1 className="font-display text-xl font-bold text-primary">Something went wrong</h1>
        <p className="mt-2 text-sm text-ink-muted">Reload the page or go back to the overview.</p>
        <div className="mt-6 flex justify-center gap-3">
          <button type="button" className="btn-outline" onClick={() => location.reload()}>
            Reload
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              location.href = underBase('/admin/overview');
            }}
          >
            Back to overview
          </button>
        </div>
      </div>
    </div>
  );
}

/** A page that crashes shows a message instead of a blank screen (the logic is in @shared/ui/ErrorBoundary). */
export default function ErrorBoundary({ children }: { children: ReactNode }) {
  return <SharedErrorBoundary fallback={() => <Fallback />}>{children}</SharedErrorBoundary>;
}
