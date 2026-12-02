import { useProfile } from '@portal/api/queries';
import { useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import { hasAttendance } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import { Skeleton } from '@shared/ui/Skeleton';
import AccountsCard from './profile/AccountsCard';
import AttendanceCard from './profile/AttendanceCard';
import CalendarCard from './profile/CalendarCard';
import DevicesCard from './profile/DevicesCard';
import LanguageCard from './profile/LanguageCard';
import NotificationsCard from './profile/NotificationsCard';

export default function ProfilePage() {
  const t = useT();
  const me = usePortal();
  const query = useProfile();
  const data = query.data;
  return (
    <div className="space-y-4">
      <h1 className="font-display text-xl font-bold text-primary dark:text-white">{t('profile.title')}</h1>
      {query.isPending && <Skeleton className="h-40 w-full" />}
      {query.isError && !data && <PageError error={query.error} retry={() => void query.refetch()} />}
      {data && <AccountsCard accounts={data.accounts} maxFarmAccounts={data.maxFarmAccounts} />}
      {data && hasAttendance(data.attendance) && <AttendanceCard attendance={data.attendance} />}
      <NotificationsCard />
      {me.modules.events && <CalendarCard />}
      <LanguageCard />
      <DevicesCard />
    </div>
  );
}
