import { useState } from 'react';
import { useSetPushPrefs } from '@portal/api/alerts';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { offersStaffPush, staffPushKey } from '@portal/lib/present';
import { usePortal } from '@portal/lib/session';
import Switch from '@shared/ui/Switch';
import PushToggle from './PushToggle';

/** The pushes of this phone and, for each kind, whether the person wants it. Requests always arrive. */
export default function NotificationsCard() {
  const t = useT();
  const me = usePortal();
  const save = useSetPushPrefs();
  const [ready, setReady] = useState(false);
  return (
    <section className="card space-y-4 p-5">
      <h2 className="font-display text-base font-semibold text-ink">{t('push.title')}</h2>
      <PushToggle variant="profile" onReady={setReady} />
      {ready && (
        <>
          <Switch
            checked={me.push.mention}
            onChange={(mention) => save.mutate({ mention })}
            label={t('push.mention')}
          />
          {me.modules.events && (
            <Switch
              checked={me.push.event}
              onChange={(event) => save.mutate({ event })}
              label={t('push.event')}
            />
          )}
          {me.modules.tickets && (
            <Switch
              checked={me.push.ticket}
              onChange={(ticket) => save.mutate({ ticket })}
              label={t('push.ticket')}
            />
          )}
          {offersStaffPush(me) && (
            <Switch
              checked={me.push.staff}
              onChange={(staff) => save.mutate({ staff })}
              label={t(staffPushKey(me))}
            />
          )}
          <p className="text-xs text-ink-muted">{t('push.request')}</p>
        </>
      )}
      <Alert text={save.error ? portalErrorText(save.error, t) : undefined} />
    </section>
  );
}
