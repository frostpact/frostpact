import { portalErrorText } from '@portal/lib/errors';
import { useT } from '@portal/i18n';

/** A read that failed: the text of the error and a button to try again. */
export function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useT();
  return (
    <div role="alert" className="card w-full max-w-md p-6 text-center">
      <p className="text-sm text-ink-muted">{portalErrorText(error, t)}</p>
      <button type="button" className="btn-primary mt-4" onClick={retry}>
        {t('common.retry')}
      </button>
    </div>
  );
}
