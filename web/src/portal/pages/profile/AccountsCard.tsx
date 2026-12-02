import { lazy, Suspense, useState } from 'react';
import type { PortalAccount } from '@api/portal';
import { useRemoveFarm, useSetAccountGiftcodes } from '@portal/api/mutations';
import { tn, useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { usePortal } from '@portal/lib/session';
import { fmtFurnace } from '@shared/lib/format';
import Badge from '@shared/ui/Badge';
import Button from '@shared/ui/Button';
import Modal from '@shared/ui/Modal';
import Switch from '@shared/ui/Switch';

// Loaded when it opens: most visits never add a farm.
const AddFarmSheet = lazy(() => import('./AddFarmSheet'));

/** The game accounts (the main one first), the gift codes of each one, and adding or removing a farm. */
export default function AccountsCard({
  accounts,
  maxFarmAccounts,
}: {
  accounts: PortalAccount[];
  maxFarmAccounts: number;
}) {
  const t = useT();
  const me = usePortal();
  const toggle = useSetAccountGiftcodes();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<PortalAccount | null>(null);
  const sorted = [...accounts].sort((a, b) => Number(b.kind === 'main') - Number(a.kind === 'main'));
  const farms = accounts.filter((a) => a.kind === 'farm').length;
  // The error belongs to the row that was toggled.
  const failedFid = toggle.error ? (toggle.variables?.fid ?? null) : null;
  return (
    <section className="card p-5">
      <h2 className="font-display text-base font-semibold text-ink">{t('profile.accounts')}</h2>
      <ul className="mt-3 divide-y divide-line">
        {sorted.map((a) => (
          <li key={a.fid} className="py-3 first:pt-0">
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate font-medium text-ink">{a.nickname}</span>
              <Badge tone={a.kind === 'main' ? 'primary' : 'neutral'}>
                {a.kind === 'main' ? t('profile.main') : t('profile.farm')}
              </Badge>
            </div>
            <p className="mt-0.5 text-sm text-ink-muted">
              {[
                fmtFurnace(a.furnaceLevel),
                a.state !== null ? t('register.state', { state: a.state }) : null,
                a.inGame?.allianceTag
                  ? t('register.inGame', { tag: a.inGame.allianceTag, rank: a.inGame.rank ?? '?' })
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <div className="mt-2 flex items-center justify-between gap-3">
              {me.modules.giftcodes ? (
                <Switch
                  checked={a.giftcodes}
                  disabled={toggle.isPending && toggle.variables?.fid === a.fid}
                  onChange={(on) => toggle.mutate({ fid: a.fid, on })}
                  label={t('profile.giftcodesOn')}
                  aria-label={`${t('profile.giftcodesOn')}: ${a.nickname}`}
                />
              ) : (
                <span />
              )}
              {a.kind === 'farm' && (
                <Button variant="ghost" size="sm" className="text-danger" onClick={() => setRemoving(a)}>
                  {t('profile.remove')}
                </Button>
              )}
            </div>
            {failedFid === a.fid && <Alert className="mt-2" text={portalErrorText(toggle.error, t)} />}
          </li>
        ))}
      </ul>
      <div className="mt-4 flex items-center justify-between gap-3">
        <span className="text-sm text-ink-muted">
          {tn('profile.farms', farms)} · {t('profile.farmsMax', { max: maxFarmAccounts })}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={farms >= maxFarmAccounts}
          onClick={() => setAdding(true)}
        >
          {t('profile.addFarm')}
        </Button>
      </div>
      {adding && (
        <Suspense fallback={null}>
          <AddFarmSheet open onClose={() => setAdding(false)} />
        </Suspense>
      )}
      {removing && <RemoveFarmDialog account={removing} onClose={() => setRemoving(null)} />}
    </section>
  );
}

/** Mounted only while open, so an error of an earlier try never shows under another farm. */
function RemoveFarmDialog({ account, onClose }: { account: PortalAccount; onClose: () => void }) {
  const t = useT();
  const remove = useRemoveFarm();
  return (
    <Modal
      open
      onClose={() => {
        if (!remove.isPending) onClose();
      }}
      closeDisabled={remove.isPending}
      title={t('profile.remove')}
      size="sm"
      footer={
        <>
          <Button variant="outline" disabled={remove.isPending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() => remove.mutate(account.fid, { onSuccess: onClose })}
          >
            {t('profile.remove')}
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-muted">{t('profile.removeText', { nickname: account.nickname })}</p>
      <Alert className="mt-3" text={remove.error ? portalErrorText(remove.error, t) : undefined} />
    </Modal>
  );
}
