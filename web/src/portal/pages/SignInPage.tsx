import { Link, useSearchParams } from 'react-router-dom';
import { useT } from '@portal/i18n';
import { Wordmark } from '@portal/layout/TopBar';
import { discordLoginUrl, signInErrorKey } from '@portal/lib/signIn';
import { PoweredBy } from '@shared/ui/PoweredBy';

/** Sign in: Discord, or the registration for a person without it. A page that needs no session. */
export default function SignInPage() {
  const t = useT();
  const [params] = useSearchParams();
  const errorKey = signInErrorKey(params.get('error'));
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-surface-page p-6">
      <div className="card w-full max-w-md p-6 text-center">
        <Wordmark size={30} />
        <h1 className="mt-5 font-display text-xl font-bold text-primary dark:text-white">
          {t('signin.title')}
        </h1>
        {errorKey && (
          <p role="alert" className="mt-4 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
            {t(errorKey)}
          </p>
        )}
        <a className="btn-primary mt-6 w-full" href={discordLoginUrl(params.get('returnTo'))}>
          {t('signin.discord')}
        </a>
        <Link className="btn-outline mt-3 w-full" to="/register">
          {t('signin.noDiscord')}
        </Link>
        <p className="mt-5 text-sm text-ink-muted">{t('signin.hint')}</p>
        <p className="mt-2 text-sm text-ink-muted">{t('signin.lost')}</p>
      </div>
      <PoweredBy
        poweredBy={t('attribution.poweredBy')}
        source={t('attribution.source')}
        license={t('attribution.license')}
        newTab={t('attribution.newTab')}
      />
    </div>
  );
}
