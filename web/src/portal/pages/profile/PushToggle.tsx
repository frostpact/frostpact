import { useEffect, useState } from 'react';
import { usePushKey } from '@portal/api/alerts';
import { useLanguage, useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { usePortal } from '@portal/lib/session';
import Switch from '@shared/ui/Switch';

type PushLib = typeof import('@portal/lib/push');

/**
 * The push of this phone. The library is loaded when the component mounts, not in the tap: Safari on iOS only
 * accepts the permission prompt inside the gesture, so the tap calls `turnOnPush` with nothing awaited before it.
 */
export default function PushToggle({
  variant,
  onReady,
}: {
  variant: 'profile' | 'status';
  /** Tells the card whether this browser can receive pushes (`ready`), so it can hide what needs them. */
  onReady?: (ready: boolean) => void;
}) {
  const t = useT();
  const me = usePortal();
  const language = useLanguage();
  const pushKey = usePushKey();
  const [lib, setLib] = useState<PushLib | null>(null);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let live = true;
    let stop = () => {};
    void import('@portal/lib/push')
      .then(async (m) => {
        if (!live) return;
        const read = async () => {
          const sub = await m.currentSubscription().catch(() => null);
          if (live) setOn(sub !== null && m.hasPushMark(me.identityId));
        };
        // The renewal at the start (syncPush) may end after this first read: read again when it does.
        stop = m.onPushSynced(() => void read());
        await read();
        if (live) setLib(m);
      })
      .catch(() => {
        if (live) setLoadFailed(true);
      });
    return () => {
      live = false;
      stop();
    };
  }, [me.identityId]);

  const key = pushKey.data ?? null;
  const support = lib && pushKey.isSuccess ? lib.pushSupport(lib.browserPushEnv(), key) : null;
  const ready = support === 'ready';
  useEffect(() => onReady?.(ready), [ready, onReady]);
  const title = variant === 'status' ? t('push.statusTitle') : t('push.on');

  const turnOn = () => {
    if (!lib || key === null) return;
    setBusy(true);
    setError(undefined);
    // Called straight from the tap: the permission request is its first step.
    lib
      .turnOnPush(me.identityId, key, language)
      .then(() => setOn(true))
      .catch((err: unknown) =>
        setError(err instanceof lib.PushDenied ? t('push.denied') : portalErrorText(err, t)),
      )
      .finally(() => setBusy(false));
  };
  const turnOff = () => {
    if (!lib) return;
    setBusy(true);
    setError(undefined);
    lib
      .turnOffPush(me.identityId)
      .then(() => setOn(false))
      .catch((err: unknown) => setError(portalErrorText(err, t)))
      .finally(() => setBusy(false));
  };

  const text =
    support === 'install'
      ? t('push.install')
      : support === 'unsupported'
        ? t('push.unsupportedText')
        : support === 'blocked'
          ? t('push.blocked')
          : support === 'off'
            ? t('push.off')
            : null;

  return (
    <div className="space-y-2">
      {variant === 'status' && <h2 className="font-display text-base font-semibold text-ink">{title}</h2>}
      {loadFailed && <Alert text={t('error.generic')} />}
      {pushKey.isError && <Alert text={portalErrorText(pushKey.error, t)} />}
      {text && <p className="text-sm text-ink-muted">{text}</p>}
      {support === 'ready' &&
        (variant === 'profile' ? (
          <Switch
            checked={on}
            disabled={busy}
            label={t('push.on')}
            onChange={(next) => (next ? turnOn() : turnOff())}
          />
        ) : (
          <button type="button" className="btn-primary w-full" disabled={busy || on} onClick={turnOn}>
            {on ? t('push.statusDone') : t('push.statusButton')}
          </button>
        ))}
      <Alert text={error} />
    </div>
  );
}
