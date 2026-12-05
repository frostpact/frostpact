import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { usePortalMe } from '@portal/api/queries';
import { firstLanguage, pickLanguage, setLanguage, useCatalogReady } from '@portal/i18n';
import PortalShell from '@portal/layout/PortalShell';
import Splash from '@portal/layout/Splash';
import { hadSession, PortalMeContext, signInSearch } from '@portal/lib/session';
import { PageError } from '@portal/layout/PageError';
import { ApiError } from '@shared/api/client';

const SignInPage = lazy(() => import('@portal/pages/SignInPage'));
const LinkPage = lazy(() => import('@portal/pages/LinkPage'));
const RegisterPage = lazy(() => import('@portal/pages/RegisterPage'));
const HomeGate = lazy(() => import('@portal/pages/HomeGate'));
const GiftCodesPage = lazy(() => import('@portal/pages/GiftCodesPage'));
const ProfilePage = lazy(() => import('@portal/pages/ProfilePage'));
const EventsPage = lazy(() => import('@portal/pages/events/EventsPage'));
const NotificationsPage = lazy(() => import('@portal/pages/NotificationsPage'));
const StaffPanelPage = lazy(() => import('@portal/pages/StaffPanelPage'));
const MorePage = lazy(() => import('@portal/pages/MorePage'));
const ChatListPage = lazy(() => import('@portal/pages/chat/ChatListPage'));
const ChannelPage = lazy(() => import('@portal/pages/chat/ChannelPage'));
const ForumPage = lazy(() => import('@portal/pages/forums/ForumPage'));
const NewPostPage = lazy(() => import('@portal/pages/forums/NewPostPage'));
const PostPage = lazy(() => import('@portal/pages/forums/PostPage'));
const TicketsPage = lazy(() => import('@portal/pages/tickets/TicketsPage'));
const NewTicketPage = lazy(() => import('@portal/pages/tickets/NewTicketPage'));
const TicketPage = lazy(() => import('@portal/pages/tickets/TicketPage'));
const SuggestionsPage = lazy(() => import('@portal/pages/suggestions/SuggestionsPage'));
const NewSuggestionPage = lazy(() => import('@portal/pages/suggestions/NewSuggestionPage'));
const SuggestionPage = lazy(() => import('@portal/pages/suggestions/SuggestionPage'));
const DonationsPage = lazy(() => import('@portal/pages/DonationsPage'));
// One stream for the whole session of an approved member, with or without the chat, over every page: it carries
// `notification` and `invalidate` too, and it is not opened again when the person moves between pages, so it keeps its
// place (`?after=`). The server answers 403 to the others, so a pending request does not open it.
const ChatLive = lazy(() => import('@portal/pages/chat/ChatLive'));

/**
 * The pages of a person need /me (read again on every return to the tab). A 401 goes to Sign in, a
 * closed portal too (with its message); the language is the person's, or the browser's.
 */
function RequirePortal() {
  const me = usePortalMe();
  const location = useLocation();
  const language = me.data ? (me.data.language ?? pickLanguage(navigator.languages)) : null;
  // Before the paint: no flash in the language of the browser. Another language waits for its catalog on the Splash.
  useLayoutEffect(() => {
    if (language) void setLanguage(language);
  }, [language]);
  const catalogReady = useCatalogReady(language);
  const identityId = me.data?.identityId;
  // Once for each person: the pushes are renewed only where this phone already has the mark of that person.
  const synced = useRef<string | null>(null);
  useEffect(() => {
    if (identityId === undefined || language === null || synced.current === identityId) return;
    synced.current = identityId;
    void import('@portal/lib/push').then((m) => m.syncPush(identityId, language)).catch(() => undefined);
  }, [identityId, language]);
  if (me.isPending || !catalogReady) return <Splash />;
  if (me.error instanceof ApiError) {
    if (me.error.status === 401) {
      const returnTo = `/portal${location.pathname}${location.search}`;
      return <Navigate to={`/signin${signInSearch(returnTo, hadSession())}`} replace />;
    }
    if (me.error.status === 403 && me.error.code === 'portal_closed') {
      return <Navigate to="/signin?error=portal_closed" replace />;
    }
  }
  // A failed read while the bot restarts keeps the data it had; without any, the person can try again.
  if (me.data === undefined) {
    return (
      <div className="min-h-screen grid place-items-center bg-surface-page p-6">
        <PageError error={me.error} retry={() => void me.refetch()} />
      </div>
    );
  }
  return (
    <PortalMeContext.Provider value={me.data}>
      {me.data.member?.status === 'approved' && (
        <Suspense fallback={null}>
          <ChatLive />
        </Suspense>
      )}
      <Outlet />
    </PortalMeContext.Provider>
  );
}

/** BrowserRouter under /portal: the path reaches the server, which answers portal.html for every one of them. */
export default function AppRouter() {
  // The first paint in the language of the browser: the Splash until its catalog is here (main.tsx asks for it).
  const catalogReady = useCatalogReady(firstLanguage);
  if (!catalogReady) return <Splash />;
  return (
    <BrowserRouter basename="/portal">
      <Suspense fallback={<Splash />}>
        <Routes>
          <Route path="signin" element={<SignInPage />} />
          <Route path="link" element={<LinkPage />} />
          <Route path="register" element={<RegisterPage />} />
          <Route element={<RequirePortal />}>
            <Route index element={<HomeGate />} />
            <Route path="chat/forum/:forumId" element={<ForumPage />} />
            <Route path="chat/forum/:forumId/new" element={<NewPostPage />} />
            <Route path="chat/forum/:forumId/:postId" element={<PostPage />} />
            <Route path="chat/:channelId" element={<ChannelPage />} />
            <Route path="tickets/:id" element={<TicketPage />} />
            <Route path="suggestions/:id" element={<SuggestionPage />} />
            <Route path="staff/requests" element={<StaffPanelPage />} />
            <Route element={<PortalShell />}>
              <Route path="chat" element={<ChatListPage />} />
              <Route path="events" element={<EventsPage />} />
              <Route path="notifications" element={<NotificationsPage />} />
              <Route path="giftcodes" element={<GiftCodesPage />} />
              <Route path="profile" element={<ProfilePage />} />
              <Route path="more" element={<MorePage />} />
              <Route path="tickets" element={<TicketsPage />} />
              <Route path="tickets/new" element={<NewTicketPage />} />
              <Route path="suggestions" element={<SuggestionsPage />} />
              <Route path="suggestions/new" element={<NewSuggestionPage />} />
              <Route path="donations" element={<DonationsPage />} />
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
