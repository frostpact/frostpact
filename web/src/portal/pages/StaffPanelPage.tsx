import { useEffect, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { staffHandoff } from '@portal/api/mutations';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import Splash from '@portal/layout/Splash';
import { portalErrorText } from '@portal/lib/errors';
import { usePortal } from '@portal/lib/session';

/** The target of a staff push: the hand-off to the requests of the panel, then the panel. */
export default function StaffPanelPage() {
  const t = useT();
  const { panelUrl } = usePortal();
  // The error of the hand-off, said as More says it: the portal closed, not staff any more.
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  // One hand-off per visit: React runs the effect twice in development.
  const asked = useRef(false);
  useEffect(() => {
    if (panelUrl === null || asked.current) return;
    asked.current = true;
    staffHandoff('requests').then(
      // `replace`: with this page left in the history, Back from the panel would land here and ask again.
      (url) => window.location.replace(url),
      (error: unknown) => setFailure({ error }),
    );
  }, [panelUrl]);
  if (panelUrl === null) return <Navigate to="/" replace />;
  if (failure === null) return <Splash />;
  return (
    <div className="space-y-4">
      <Alert text={portalErrorText(failure.error, t)} />
      <Link to="/more" className="text-sm font-medium text-primary underline">
        {t('nav.more')}
      </Link>
    </div>
  );
}
