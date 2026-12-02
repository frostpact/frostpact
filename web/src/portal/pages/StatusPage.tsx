import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSetLanguage } from '@portal/api/mutations';
import { setLanguage, useLanguage, useT, type PortalLanguage } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import TopBar from '@portal/layout/TopBar';
import { portalErrorText } from '@portal/lib/errors';
import { usePortal } from '@portal/lib/session';
import { canRegisterAgain, offersPush, statusView } from '@portal/lib/status';

const LinkRequestBanner = lazy(() => import('./LinkRequestBanner'));
const PushToggle = lazy(() => import('./profile/PushToggle'));
const DeleteDataDialog = lazy(() => import('./DeleteDataDialog'));

const LANGUAGES: { code: PortalLanguage; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'ru', name: 'Русский' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'zh-CN', name: '简体中文' },
];

/**
 * The page of a person who is not approved: the state of the request, the language, and Delete my
 * data. It is read again each time the tab comes back to the front (RequirePortal).
 */
export default function StatusPage() {
  const t = useT();
  const me = usePortal();
  const language = useLanguage();
  const setPrefs = useSetLanguage();
  const [deleting, setDeleting] = useState(false);
  // oxlint-disable-next-line react/purity -- the date only decides the text of the status; a re-render may recompute it
  const view = statusView(me.member, new Date());
  return (
    <div className="min-h-screen bg-surface-page">
      <TopBar />
      <main className="mx-auto max-w-lg px-4 py-4">
        {!me.hasDiscord && (
          <Suspense fallback={null}>
            <LinkRequestBanner />
          </Suspense>
        )}
        <section className="card p-5">
          {view.kind === 'pending' && (
            <>
              <p className="text-base text-ink">{t('status.pending', { alliance: view.alliance })}</p>
              <p className="mt-2 text-sm text-ink-muted">{t('status.pendingHint')}</p>
            </>
          )}
          {view.kind === 'rejected' && (
            <>
              <p className="text-base text-ink">{t('status.rejected', { alliance: view.alliance })}</p>
              {view.reason && (
                <p className="mt-2 text-sm text-ink-muted">{t('status.reason', { reason: view.reason })}</p>
              )}
              {view.retryAt && (
                <p className="mt-2 text-sm text-ink-muted">{t('status.retryAt', { time: view.retryAt })}</p>
              )}
            </>
          )}
          {view.kind === 'left' && (
            <p className="text-base text-ink">{t('status.left', { alliance: view.alliance })}</p>
          )}
          {view.kind === 'none' && <p className="text-base text-ink">{t('status.noRequest')}</p>}
          {canRegisterAgain(view) && (
            <Link className="btn-primary mt-4 w-full" to="/register">
              {t('status.registerAgain')}
            </Link>
          )}
        </section>
        {offersPush(view, me) && (
          <section className="card mt-4 p-5">
            <Suspense fallback={null}>
              <PushToggle variant="status" />
            </Suspense>
          </section>
        )}
        <section className="card mt-4 p-5">
          <label htmlFor="language" className="label">
            {t('profile.language')}
          </label>
          <select
            id="language"
            className="input"
            value={language}
            onChange={(e) => {
              const next = e.target.value as PortalLanguage;
              // The catalog first, then the save: the /me read again after it then finds the texts here.
              void setLanguage(next).then(() => setPrefs.mutate(next));
            }}
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
          <Alert className="mt-2" text={setPrefs.error ? portalErrorText(setPrefs.error, t) : undefined} />
          <button
            type="button"
            className="btn-ghost mt-4 w-full text-danger"
            onClick={() => setDeleting(true)}
          >
            {t('more.deleteData')}
          </button>
        </section>
      </main>
      {deleting && (
        <Suspense fallback={null}>
          <DeleteDataDialog open onClose={() => setDeleting(false)} />
        </Suspense>
      )}
    </div>
  );
}
