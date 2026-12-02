import { Navigate, useNavigate } from 'react-router-dom';
import { useLinkSignIn } from '@portal/api/mutations';
import { useT } from '@portal/i18n';
import { Wordmark } from '@portal/layout/TopBar';
import { portalErrorText } from '@portal/lib/errors';
import { takeLinkCode } from '@portal/lib/signIn';
import Button from '@shared/ui/Button';

/**
 * The personal link: the code comes in the fragment, leaves the address at once, and is used only when
 * the person taps the button (the apps that preview a link never get here).
 */
export default function LinkPage() {
  const t = useT();
  const navigate = useNavigate();
  const signIn = useLinkSignIn();
  const code = takeLinkCode(window);
  if (code === null) return <Navigate to="/signin?error=link_expired" replace />;
  return (
    <div className="min-h-screen grid place-items-center bg-surface-page p-6">
      <div className="card w-full max-w-md p-6 text-center">
        <Wordmark size={30} />
        <h1 className="mt-5 font-display text-xl font-bold text-primary dark:text-white">
          {t('link.title')}
        </h1>
        {signIn.error && (
          <p role="alert" className="mt-4 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
            {portalErrorText(signIn.error, t)}
          </p>
        )}
        <Button
          className="mt-6 w-full"
          loading={signIn.isPending}
          onClick={() => signIn.mutate(code, { onSuccess: () => navigate('/', { replace: true }) })}
        >
          {t('link.continue')}
        </Button>
      </div>
    </div>
  );
}
