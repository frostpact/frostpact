import { useAnswerLinkRequest } from '@portal/api/mutations';
import { useLinkRequest } from '@portal/api/queries';
import { useT } from '@portal/i18n';
import { portalErrorText } from '@portal/lib/errors';
import { usePortal } from '@portal/lib/session';

/**
 * A Discord account says it is this person: confirm or deny. Only for a person without Discord; after the
 * answer /me and the request are read again, so the banner goes away.
 */
export default function LinkRequestBanner() {
  const t = useT();
  const me = usePortal();
  const query = useLinkRequest(!me.hasDiscord);
  const answer = useAnswerLinkRequest();
  const request = query.data;
  if (me.hasDiscord) return null;
  // The server uses the request up even when it answers with an error, so the read that follows finds none: the
  // notice stays until the person closes it.
  if (!request) {
    return answer.error ? (
      <div
        role="alert"
        className="mb-4 flex items-start justify-between gap-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
      >
        <span>{portalErrorText(answer.error, t)}</span>
        <button type="button" className="font-semibold underline" onClick={() => answer.reset()}>
          {t('common.close')}
        </button>
      </div>
    ) : null;
  }
  const name = `${request.discordName} (@${request.discordUsername})`;
  return (
    <section
      role="region"
      aria-label={t('linkRequest.title', { name })}
      className="card mb-4 border-accent p-4"
    >
      <h2 className="font-display text-base font-bold text-primary dark:text-white">
        {t('linkRequest.title', { name })}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{t('linkRequest.text')}</p>
      {answer.error && (
        <p role="alert" className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
          {portalErrorText(answer.error, t)}
        </p>
      )}
      <div className="mt-3 flex gap-3">
        <button
          type="button"
          className="btn-outline flex-1"
          disabled={answer.isPending}
          onClick={() => answer.mutate({ id: request.id, answer: 'deny' })}
        >
          {t('linkRequest.deny')}
        </button>
        <button
          type="button"
          className="btn-primary flex-1"
          disabled={answer.isPending}
          onClick={() => answer.mutate({ id: request.id, answer: 'confirm' })}
        >
          {t('linkRequest.confirm')}
        </button>
      </div>
    </section>
  );
}
