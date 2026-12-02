/** Hero card of the member page: identity, chips, quick numbers and the Manage member actions of the server. */
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import clsx from 'clsx';
import {
  ArrowLeftRight,
  CalendarCheck,
  Clock,
  Gift,
  Medal,
  Shield,
  ShieldOff,
  UserMinus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { Alliance, MemberDetail, PlayerAccount, Rank } from '@api/admin';
import {
  actionFailed,
  actionFeedback,
  useChangeRank,
  useRemoveMember,
  useSetDiplomat,
  useTransferMember,
} from '@admin/api/mutations';
import { AllianceTag, AttendanceRate, PermissionHint, RankChip, StatusPill } from '@admin/domain';
import { rankChoices } from '@admin/lib/members';
import { useScope } from '@admin/lib/scope';
import { fmtDate, fmtRelative } from '@shared/lib/format';
import { Badge, Button, ConfirmDialog, Modal, Select, Tooltip } from '@shared/ui';
import { BigAvatar, CopyValue, DAY_MS } from './MemberDetailShared';

const RANK_ROLE: Record<Rank, string> = {
  R5: 'Alliance leader',
  R4: 'Officer (staff)',
  R3: 'Member',
  R2: 'Member',
  R1: 'Member',
};

function MiniStat({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <span className="flex h-full min-w-0 items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5 sm:gap-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-100 text-primary">
        <Icon className="h-4 w-4" />
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] font-semibold uppercase leading-tight tracking-wide text-ink-faint">
          {label}
        </span>
        <span className="mt-0.5 block text-sm font-semibold leading-tight text-ink">{children}</span>
      </span>
    </span>
  );
}

export interface MemberDetailHeaderProps {
  detail: MemberDetail;
  alliance: Alliance | undefined;
  accounts: PlayerAccount[];
  onTab: (tab: string) => void;
}

export default function MemberDetailHeader({ detail, alliance, accounts, onTab }: MemberDetailHeaderProps) {
  const navigate = useNavigate();
  const { inScope, alliance: allianceById } = useScope();
  const { row, giftCodes } = detail;
  const { member, actions } = row;
  const [rankOpen, setRankOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [dipOpen, setDipOpen] = useState(false);
  const [newRank, setNewRank] = useState<Rank | null>(null);
  const [dest, setDest] = useState('');
  const changeRank = useChangeRank();
  const transfer = useTransferMember();
  const remove = useRemoveMember();
  const diplomat = useSetDiplomat();

  const farms = accounts.filter((a) => a.kind === 'farm');
  const nickname = row.nickname;
  const user = member.discordName;
  const choices = rankChoices(row);
  const destinations = actions.transferTo.map((id) => allianceById(id)).filter((a) => a !== undefined);

  // ---- quick numbers
  const redeemed = (giftCodes ?? []).filter((r) => r.status === 'success').length;
  const memberDays = member.approvedAt
    ? Math.max(0, Math.floor((Date.now() - new Date(member.approvedAt).getTime()) / DAY_MS))
    : null;

  const openRank = () => {
    setNewRank(choices.find((o) => o.verdict.ok)?.rank ?? null);
    setRankOpen(true);
  };
  const openMove = () => {
    setDest(destinations[0]?.id ?? '');
    setMoveOpen(true);
  };

  const submitRank = () => {
    const rank = newRank;
    if (!rank) return;
    changeRank.mutate(
      { id: member.id, rank },
      {
        onSuccess: (res) => {
          setRankOpen(false);
          actionFeedback('Rank changed', `${user} is now ${rank}. Discord roles are updated.`, res);
        },
        onError: actionFailed,
      },
    );
  };
  const submitMove = () => {
    const target = destinations.find((a) => a.id === dest);
    if (!target) return;
    transfer.mutate(
      { id: member.id, allianceId: target.id },
      {
        onSuccess: (res) => {
          setMoveOpen(false);
          actionFeedback(
            'Member moved',
            `${user} moved to ${target.tag} (rank reset to R1). The ${target.tag} staff is notified.`,
            res,
          );
          if (!inScope(target.id)) navigate('/members');
        },
        onError: actionFailed,
      },
    );
  };
  const submitRemove = () =>
    remove.mutate(
      { id: member.id },
      {
        onSuccess: (res) =>
          actionFeedback('Member removed', `${user} was removed from the alliance. Gift codes are off.`, res),
        onError: actionFailed,
      },
    );
  const submitDiplomat = () => {
    const on = !member.diplomat;
    diplomat.mutate(
      { id: member.id, on },
      {
        onSuccess: (res) =>
          actionFeedback(
            on ? 'Diplomat role given' : 'Diplomat role taken',
            on ? `${user} is now a Diplomat.` : `${user} is no longer a Diplomat.`,
            res,
          ),
        onError: actionFailed,
      },
    );
  };

  const stripe =
    member.status === 'approved'
      ? 'bg-gradient-to-r from-primary via-accent-500 to-accent'
      : member.status === 'pending'
        ? 'bg-gradient-to-r from-amber-400 to-warning'
        : member.status === 'rejected'
          ? 'bg-danger'
          : 'bg-gradient-to-r from-ink-faint to-line';

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="card overflow-hidden"
    >
      <div className={clsx('h-1.5 w-full', stripe)} />
      <div className="p-4 sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 gap-4">
            <BigAvatar name={nickname} />
            <div className="min-w-0">
              <h1 className="break-words font-display text-[22px] font-bold leading-tight tracking-tight text-ink sm:text-[26px]">
                {nickname}
              </h1>
              <p className="mt-0.5 text-sm text-ink-muted">@{member.discordName}</p>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <RankChip rank={member.rank} />
                <AllianceTag alliance={alliance} showName />
                <StatusPill kind="member" value={member.status} />
                {member.diplomat && (
                  <Tooltip label="Read from the Discord roles">
                    <span className="chip cursor-help bg-accent-100 text-accent-700">
                      <Shield className="h-3 w-3" aria-hidden />
                      Diplomat
                    </span>
                  </Tooltip>
                )}
                {!member.inServer && <Badge tone="neutral">Not in the server</Badge>}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-ink-muted">
                {member.approvedAt ? (
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarCheck className="h-3.5 w-3.5" />
                    Joined {fmtDate(member.approvedAt)}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5" />
                    Requested {fmtRelative(member.requestedAt)}
                  </span>
                )}
                {row.main && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
                      Player ID
                    </span>
                    <CopyValue label="Player ID" value={row.main.fid} />
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2 lg:w-[460px] lg:shrink-0 [&_button]:w-full [&_button]:justify-center [&_span.inline-flex]:w-full">
            <PermissionHint verdict={actions.rank}>
              <Button variant="primary" icon={Medal} onClick={openRank}>
                Change rank
              </Button>
            </PermissionHint>
            <PermissionHint verdict={actions.transfer}>
              <Button variant="outline" icon={ArrowLeftRight} onClick={openMove}>
                Move to another alliance
              </Button>
            </PermissionHint>
            <PermissionHint verdict={actions.diplomat}>
              <Button
                variant="outline"
                icon={member.diplomat ? ShieldOff : Shield}
                onClick={() => setDipOpen(true)}
              >
                {member.diplomat ? 'Take the Diplomat role' : 'Give the Diplomat role'}
              </Button>
            </PermissionHint>
            <PermissionHint verdict={actions.remove}>
              <Button
                variant="outline"
                icon={UserMinus}
                onClick={() => setRemoveOpen(true)}
                className="!text-danger"
              >
                Remove from the alliance
              </Button>
            </PermissionHint>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => onTab('accounts')}
            className="block min-w-0 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
          >
            <MiniStat icon={Users} label="Accounts">
              {accounts.length === 0
                ? 'None'
                : `1 main${farms.length ? ` + ${farms.length} farm${farms.length > 1 ? 's' : ''}` : ''}`}
            </MiniStat>
          </button>
          <button
            type="button"
            onClick={() => onTab('attendance')}
            className="block min-w-0 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
          >
            <MiniStat icon={CalendarCheck} label="Attendance 30 days">
              <AttendanceRate value={row.rate30} size="sm" />
            </MiniStat>
          </button>
          {giftCodes !== null ? (
            <button
              type="button"
              onClick={() => onTab('gift-codes')}
              className="block min-w-0 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            >
              <MiniStat icon={Gift} label="Gift codes redeemed">
                {giftCodes.length === 0 ? 'None yet' : `${redeemed} of ${giftCodes.length}`}
              </MiniStat>
            </button>
          ) : (
            <MiniStat icon={Gift} label="Gift codes">
              —
            </MiniStat>
          )}
          <MiniStat icon={Clock} label="Member for">
            {memberDays === null
              ? 'Not a member yet'
              : memberDays === 0
                ? 'Since today'
                : `${memberDays} day${memberDays === 1 ? '' : 's'}`}
          </MiniStat>
        </div>
      </div>

      {/* Change rank */}
      <Modal
        open={rankOpen}
        onClose={() => setRankOpen(false)}
        title="Change rank"
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setRankOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submitRank} disabled={!newRank} loading={changeRank.isPending}>
              Change rank
            </Button>
          </>
        }
      >
        <p className="mb-3 text-ink-muted">
          New rank for <span className="font-medium text-ink">{user}</span>. Now {member.rank}.
        </p>
        <fieldset className="space-y-2" aria-label="New rank">
          {choices.map(({ rank, verdict }) => {
            const disabled = !verdict.ok;
            const checked = newRank === rank;
            return (
              <label
                key={rank}
                className={clsx(
                  'flex items-start gap-3 rounded-xl border px-3 py-2.5 transition',
                  disabled
                    ? 'cursor-not-allowed border-line bg-surface-muted/50'
                    : checked
                      ? 'cursor-pointer border-accent-500 bg-accent-50'
                      : 'cursor-pointer border-line hover:bg-surface-muted',
                )}
              >
                <input
                  type="radio"
                  name="rank"
                  value={rank}
                  checked={checked}
                  disabled={disabled}
                  onChange={() => setNewRank(rank)}
                  className="mt-1 h-4 w-4 accent-primary"
                />
                <span className="min-w-0 flex-1">
                  <span className={clsx('flex items-center gap-2', disabled && 'opacity-60')}>
                    <RankChip rank={rank} size="sm" />
                    <span className="text-sm text-ink">{RANK_ROLE[rank]}</span>
                    {rank === member.rank && <Badge tone="neutral">Current</Badge>}
                  </span>
                  {!verdict.ok && <span className="mt-1 block text-xs text-ink-muted">{verdict.reason}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
        <p className="mt-3 text-xs text-ink-muted">
          Discord roles are recalculated: R1-R3 get only the alliance role, R4 and R5 add their own.
        </p>
      </Modal>

      {/* Move to another alliance */}
      <Modal
        open={moveOpen}
        onClose={() => setMoveOpen(false)}
        title="Move to another alliance"
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setMoveOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submitMove} disabled={!dest} loading={transfer.isPending}>
              Move member
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-ink-muted">
            Move <span className="font-medium text-ink">{user}</span> from [{alliance?.tag ?? '?'}] to:
          </p>
          <Select
            label="Destination"
            value={dest}
            onChange={(e) => setDest(e.target.value)}
            options={destinations.map((a) => ({ value: a.id, label: `[${a.tag}] ${a.name}` }))}
          />
          <p className="rounded-xl bg-warning px-3 py-2 text-xs text-amber-800">
            The rank goes back to R1 and the staff of the destination is notified.
          </p>
          {dest && !inScope(dest) && (
            <p className="text-xs text-ink-muted">
              You will not see this member any more after the move: the page goes back to Members.
            </p>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={removeOpen}
        onClose={() => setRemoveOpen(false)}
        onConfirm={submitRemove}
        danger
        title="Remove from the alliance"
        confirmLabel="Remove"
        text={`Remove ${nickname} from ${alliance?.tag ?? 'the alliance'}? Gift codes stop and roles are removed.`}
      />

      <ConfirmDialog
        open={dipOpen}
        onClose={() => setDipOpen(false)}
        onConfirm={submitDiplomat}
        title={member.diplomat ? 'Take the Diplomat role' : 'Give the Diplomat role'}
        confirmLabel={member.diplomat ? 'Take the role' : 'Give the role'}
        text={
          member.diplomat
            ? `${user} loses the Diplomat role on Discord.`
            : `${user} gets the Diplomat role on Discord.`
        }
      />
    </motion.section>
  );
}
