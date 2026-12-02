import { useEffect } from 'react';
import { CircleAlert, RotateCw } from 'lucide-react';
import { ApiError, NETWORK_MESSAGE } from '@shared/api/client';
import { EmptyState } from '@shared/ui';

/** What a page shows when its data cannot be read. */
export function errorText(err: unknown): string {
  if (!(err instanceof ApiError)) return NETWORK_MESSAGE;
  if (err.code === 'error')
    return `Something went wrong (ref: ${err.ref ?? '?'}). Please try again or contact an Admin.`;
  return err.message;
}

export function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const starting = error instanceof ApiError && error.code === 'starting';
  // 503 starting: the bot is coming back, try again by itself after 10 s.
  useEffect(() => {
    if (!starting) return;
    const id = window.setTimeout(retry, 10_000);
    return () => window.clearTimeout(id);
  }, [starting, retry]);
  return (
    <EmptyState
      icon={CircleAlert}
      title={errorText(error)}
      action={
        <button type="button" className="btn-outline btn-sm" onClick={retry}>
          <RotateCw className="h-4 w-4" />
          Retry
        </button>
      }
      className="py-16"
    />
  );
}
export default PageError;
