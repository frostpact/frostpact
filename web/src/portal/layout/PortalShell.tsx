import { lazy, Suspense } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { usePortal } from '@portal/lib/session';
import BottomBar from './BottomBar';
import TopBar from './TopBar';

// Lazy: only a person without Discord who has a request sees it, and the first page does not need it.
const LinkRequestBanner = lazy(() => import('@portal/pages/LinkRequestBanner'));

/** The frame of a member's pages: the top bar, the content (a phone's width) and the bottom bar. */
export default function PortalShell() {
  const me = usePortal();
  // Only an approved member has these pages: the others go to the start page, which shows the state of the request.
  if (me.member?.status !== 'approved') return <Navigate to="/" replace />;
  return (
    <div className="min-h-screen bg-surface-page">
      <TopBar bell />
      <main className="mx-auto max-w-lg px-4 pt-4 pb-24">
        {!me.hasDiscord && (
          <Suspense fallback={null}>
            <LinkRequestBanner />
          </Suspense>
        )}
        <Outlet />
      </main>
      <BottomBar />
    </div>
  );
}
