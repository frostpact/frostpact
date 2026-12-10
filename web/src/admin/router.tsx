import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { useMe } from '@admin/api/queries';
import { hadSession, signInSearch } from '@admin/api/session';
import { Logo } from '@admin/domain';
import AppShell from '@admin/layout/AppShell';
import { PageError } from '@admin/layout/PageState';
import RouteGate from '@admin/layout/RouteGate';
import { MeContext } from '@admin/lib/scope';
import { ApiError } from '@shared/api/client';
import { underBase } from '@shared/basePath';

const OverviewPage = lazy(() => import('@admin/pages/overview/OverviewPage'));
const MembersPage = lazy(() => import('@admin/pages/members/MembersPage'));
const MemberPage = lazy(() => import('@admin/pages/members/MemberPage'));
const AddMemberPage = lazy(() => import('@admin/pages/members/AddMemberPage'));
const DiplomatsPage = lazy(() => import('@admin/pages/diplomats/DiplomatsPage'));
const RequestsPage = lazy(() => import('@admin/pages/requests/RequestsPage'));
const EventsPage = lazy(() => import('@admin/pages/events/EventsPage'));
const EventPage = lazy(() => import('@admin/pages/events/EventPage'));
const EventEditorPage = lazy(() => import('@admin/pages/events/EventEditorPage'));
const OccurrencePage = lazy(() => import('@admin/pages/events/OccurrencePage'));
const AttendancePage = lazy(() => import('@admin/pages/attendance/AttendancePage'));
const GiftCodesPage = lazy(() => import('@admin/pages/giftcodes/GiftCodesPage'));
const GiftCodePage = lazy(() => import('@admin/pages/giftcodes/GiftCodePage'));
const AiSettingsPage = lazy(() => import('@admin/pages/settings/AiSettingsPage'));
const AiUsagePage = lazy(() => import('@admin/pages/aiUsage/AiUsagePage'));
const PortalChannelsPage = lazy(() => import('@admin/pages/portalChannels/PortalChannelsPage'));
const DonationsPage = lazy(() => import('@admin/pages/donations/DonationsPage'));
const DonationSettingsPage = lazy(() => import('@admin/pages/donations/DonationSettingsPage'));
const AlliancesPage = lazy(() => import('@admin/pages/alliances/AlliancesPage'));
const ActivityPage = lazy(() => import('@admin/pages/activity/ActivityPage'));
const SettingsPage = lazy(() => import('@admin/pages/settings/SettingsPage'));
const LoginPage = lazy(() => import('@admin/pages/auth/LoginPage'));

function Splash() {
  return (
    <div className="min-h-screen grid place-items-center bg-surface-page" aria-busy="true">
      <Logo size={30} />
    </div>
  );
}

/** The staff area needs a session: /me decides; a 401 goes to Sign in with returnTo. */
function RequireSession() {
  const me = useMe();
  const location = useLocation();
  if (me.isPending) return <Splash />;
  if (me.isError && me.error instanceof ApiError && me.error.status === 401) {
    const returnTo = `/admin${location.pathname}${location.search}`;
    return <Navigate to={`/login${signInSearch(returnTo, hadSession())}`} replace />;
  }
  // A read of /me that failed while the bot restarts (the stream asks again when it closes) keeps the page.
  if (me.data === undefined) {
    return (
      <div className="min-h-screen grid place-items-center bg-surface-page p-6">
        <PageError error={me.error} retry={() => void me.refetch()} />
      </div>
    );
  }
  return (
    <MeContext.Provider value={me.data}>
      <Outlet />
    </MeContext.Provider>
  );
}

/** BrowserRouter under /admin: the path reaches the server, deep links survive Sign in. */
export default function AppRouter() {
  return (
    <BrowserRouter basename={underBase('/admin')}>
      <Suspense fallback={<Splash />}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<RequireSession />}>
            <Route element={<AppShell />}>
              <Route index element={<Navigate to="/overview" replace />} />
              <Route path="overview" element={<OverviewPage />} />
              <Route path="members" element={<MembersPage />} />
              <Route path="members/add" element={<AddMemberPage />} />
              <Route path="members/:id" element={<MemberPage />} />
              <Route path="diplomats" element={<DiplomatsPage />} />
              <Route path="requests" element={<RequestsPage />} />
              {/* The pages of the events module: hidden and closed while it is off. */}
              <Route element={<RouteGate module="events" />}>
                <Route path="events" element={<EventsPage />} />
                <Route path="events/new" element={<EventEditorPage />} />
                <Route path="events/:id" element={<EventPage />} />
                <Route path="events/:id/edit" element={<EventEditorPage />} />
                <Route path="events/:id/occurrences/:occurrenceId" element={<OccurrencePage />} />
                <Route path="attendance" element={<AttendancePage />} />
              </Route>
              <Route element={<RouteGate module="giftcodes" />}>
                <Route path="gift-codes" element={<GiftCodesPage />} />
                <Route path="gift-codes/:code" element={<GiftCodePage />} />
              </Route>
              {/* The Admins' pages: an R4/R5 goes back to the Overview. */}
              <Route element={<RouteGate adminOnly />}>
                <Route element={<RouteGate module="donations" />}>
                  <Route path="donations" element={<DonationsPage />} />
                  <Route path="donations/settings" element={<DonationSettingsPage />} />
                </Route>
                <Route path="alliances" element={<AlliancesPage />} />
                <Route element={<RouteGate module="chat" />}>
                  <Route path="portal-channels" element={<PortalChannelsPage />} />
                </Route>
                <Route element={<RouteGate module="ai" />}>
                  <Route path="settings/ai" element={<AiSettingsPage />} />
                  <Route path="ai-usage" element={<AiUsagePage />} />
                </Route>
              </Route>
              <Route path="activity" element={<ActivityPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/overview" replace />} />
            </Route>
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
