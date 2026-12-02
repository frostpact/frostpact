import { useRef, useState } from 'react';
import { useCalendar, useResetCalendar } from '@portal/api/alerts';
import { useLanguage, useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { relativeTime } from '@portal/lib/present';
import { webcalUrl } from '@portal/lib/profileView';
import Button from '@shared/ui/Button';
import Modal from '@shared/ui/Modal';

/**
 * The calendar address. The address of a new link is shown once and lives only in this component: leave the
 * page and it is gone.
 */
export default function CalendarCard() {
  const t = useT();
  const language = useLanguage();
  const calendar = useCalendar();
  const reset = useResetCalendar();
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const url = reset.data?.url ?? null;
  const active = calendar.data?.active ?? false;

  const make = () => {
    setCopied(false);
    reset.mutate(language, { onSettled: () => setConfirming(false) });
  };
  const copy = () => {
    if (url === null) return;
    const field = inputRef.current;
    const select = () => field?.select();
    const write = navigator.clipboard?.writeText(url);
    // No clipboard, or it refuses: the field is selected so the person copies by hand.
    if (!write) return select();
    write.then(() => setCopied(true)).catch(select);
  };

  return (
    <section className="card space-y-3 p-5">
      <h2 className="font-display text-base font-semibold text-ink">{t('calendar.title')}</h2>
      {calendar.isError && !calendar.data && <Alert text={portalErrorText(calendar.error, t)} />}
      {calendar.data && !active && url === null && (
        <>
          <p className="text-sm text-ink-muted">{t('calendar.text')}</p>
          <Button loading={reset.isPending} onClick={make}>
            {t('calendar.get')}
          </Button>
        </>
      )}
      {url !== null && (
        <div className="space-y-2">
          <input
            ref={inputRef}
            className="input"
            readOnly
            value={url}
            aria-label={t('calendar.title')}
            onFocus={(e) => e.target.select()}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={copy}>
              {copied ? t('calendar.copied') : t('calendar.copy')}
            </Button>
            <a className="btn-ghost" href={webcalUrl(url)}>
              {t('calendar.open')}
            </a>
          </div>
          <p className="text-sm text-ink">{t('calendar.once')}</p>
          <p className="text-xs text-ink-muted">{t('calendar.hint')}</p>
        </div>
      )}
      {calendar.data && active && (
        <>
          {url === null && calendar.data.createdAt && (
            <p className="text-sm text-ink-muted">
              {t('calendar.active', {
                // oxlint-disable-next-line react/purity -- the date only decides the text; a re-render may recompute it
                at: relativeTime(calendar.data.createdAt, new Date(), language),
              })}
            </p>
          )}
          <Button variant="outline" onClick={() => setConfirming(true)}>
            {t('calendar.reset')}
          </Button>
        </>
      )}
      <Alert text={reset.error ? portalErrorText(reset.error, t) : undefined} />
      <Modal
        open={confirming}
        onClose={() => {
          if (!reset.isPending) setConfirming(false);
        }}
        closeDisabled={reset.isPending}
        title={t('calendar.reset')}
        size="sm"
        footer={
          <>
            <Button variant="outline" disabled={reset.isPending} onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </Button>
            <Button loading={reset.isPending} onClick={make}>
              {t('calendar.reset')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink-muted">{t('calendar.resetText')}</p>
      </Modal>
    </section>
  );
}
