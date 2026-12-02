import { Navigate } from 'react-router-dom';
import { homePath } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import StatusPage from './StatusPage';

/** The start page: an approved member opens the first entry of the bar: Chat, Events, Gift codes or Profile; the others see the state of their request. */
export default function HomeGate() {
  const me = usePortal();
  if (me.member?.status === 'approved') return <Navigate to={homePath(me)} replace />;
  return <StatusPage />;
}
