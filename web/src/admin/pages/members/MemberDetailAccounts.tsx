/** Accounts tab of the member page: main account and farm accounts (read-only, as in the bot). */
import { Info, UserX } from 'lucide-react';
import type { Member, PlayerAccount } from '@api/admin';
import { FurnaceLabel } from '@admin/domain';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Badge, DataTable, EmptyState, type Column } from '@shared/ui';
import { CopyValue, GiftcodesChip, dataSourceText, inGameText } from './MemberDetailShared';

export interface MemberDetailAccountsProps {
  member: Member;
  accounts: PlayerAccount[];
}

export default function MemberDetailAccounts({ member, accounts }: MemberDetailAccountsProps) {
  const farms = accounts.filter((a) => a.kind === 'farm').length;

  if (accounts.length === 0) {
    return (
      <div className="card">
        <EmptyState
          icon={UserX}
          title="No accounts"
          text={
            member.status === 'rejected'
              ? 'The bot deletes the accounts of a rejected request.'
              : 'This member has no accounts on record.'
          }
        />
      </div>
    );
  }

  const columns: Column<PlayerAccount>[] = [
    {
      key: 'nickname',
      header: 'Account',
      sortValue: (a) => (a.kind === 'main' ? '0' : '1') + a.nickname,
      render: (a) => (
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-ink">{a.nickname}</span>
          <Badge tone={a.kind === 'main' ? 'primary' : 'neutral'}>
            {a.kind === 'main' ? 'Main' : 'Farm'}
          </Badge>
        </span>
      ),
    },
    { key: 'fid', header: 'Player ID', render: (a) => <CopyValue label="Player ID" value={a.fid} /> },
    {
      key: 'furnace',
      header: 'Furnace',
      render: (a) =>
        a.kind === 'main' ? (
          <FurnaceLabel level={a.furnaceLevel} showRaw />
        ) : (
          <span className="text-xs text-ink-faint">Not tracked</span>
        ),
    },
    { key: 'state', header: 'State', render: (a) => a.state ?? <span className="text-ink-faint">?</span> },
    {
      key: 'ingame',
      header: 'In game',
      hideBelow: 'lg',
      render: (a) => (
        <span className="break-words">
          {inGameText(a)}
          {a.allianceMismatchDays > 0 && (
            <span className="ml-1.5 text-xs text-amber-800">
              · {a.allianceMismatchDays} day{a.allianceMismatchDays === 1 ? '' : 's'} elsewhere
            </span>
          )}
        </span>
      ),
    },
    { key: 'gift', header: 'Gift codes', render: (a) => <GiftcodesChip on={a.giftcodesEnabled} /> },
    {
      key: 'synced',
      header: 'Last synced',
      hideBelow: 'lg',
      render: (a) =>
        a.lastSyncedAt ? (
          <span title={fmtDateTime(a.lastSyncedAt)} className="whitespace-nowrap text-ink-muted">
            {fmtRelative(a.lastSyncedAt)}
          </span>
        ) : (
          <span className="text-ink-muted">Never</span>
        ),
    },
    {
      key: 'source',
      header: 'Data source',
      hideBelow: 'lg',
      render: (a) => <span className="whitespace-nowrap text-ink-muted">{dataSourceText(a)}</span>,
    },
  ];

  return (
    <div className="space-y-3">
      <h2 className="font-display text-base font-semibold text-ink">
        Main account · Farm accounts ({farms})
      </h2>
      <DataTable rows={accounts} columns={columns} rowKey={(a) => a.fid} pageSize={10} />
      <p className="flex items-start gap-2 text-xs text-ink-muted">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Only the player can turn gift codes on or off, and add or remove farm accounts (from My profile in
        Discord). The furnace is tracked for the main account only.
      </p>
    </div>
  );
}
