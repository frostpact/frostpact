/**
 * Gift codes (/gift-codes): every code, shared by the alliances, with the results of
 * the accounts in scope; a code added by the staff, the queue paused with a note and resumed by an Admin. The list
 * follows a code being checked or redeemed every 5 seconds (no log row says so).
 */
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ChevronRight,
  CircleCheck,
  CircleX,
  Gift,
  Loader,
  Pause,
  Play,
  Plus,
  Radio,
  Search,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import clsx from 'clsx';
import type { GiftCode, GiftCodeQueue, GiftCodeStatus } from '@api/admin';
import {
  actionFailed,
  actionFeedback,
  useAddGiftCode,
  usePauseQueue,
  useResumeQueue,
} from '@admin/api/mutations';
import { useGiftCodes } from '@admin/api/queries';
import { PermissionHint, StatusPill } from '@admin/domain';
import { GIFTCODE_REDEEM_OFF, giftCodeStatusText } from '@admin/domain/labels';
import { PageError } from '@admin/layout/PageState';
import { useScope } from '@admin/lib/scope';
import { to } from '@admin/routes';
import { feedback } from '@admin/store/ui';
import { ApiError } from '@shared/api/client';
import { fmtDateTime, fmtRelative, fmtTime, LOCALE } from '@shared/lib/format';
import {
  Button,
  DataTable,
  EmptyState,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Skeleton,
  Textarea,
  Tooltip,
  type Column,
} from '@shared/ui';
import {
  CopyCodeButton,
  emptyCounts,
  FilterPill,
  PillRow,
  RedemptionBar,
  RedemptionCountsLine,
  RedemptionLegend,
  ScopeNote,
} from './GiftCodeParts';

type StatusFilter = 'all' | GiftCodeStatus;
type SourceFilter = 'all' | 'auto' | 'manual';

/** Pill order of the bot: what is moving first, then closed codes. */
const STATUS_PILLS: { key: StatusFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Being redeemed' },
  { key: 'validating', label: 'Checking' },
  { key: 'completed', label: 'Done' },
  { key: 'invalid', label: 'Not valid' },
  { key: 'expired', label: 'Expired' },
  { key: 'used_up', label: 'Limit reached' },
];
const MONTH = new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', month: 'long', year: 'numeric' });

export default function GiftCodesPage() {
  const navigate = useNavigate();
  const { me, admin } = useScope();
  // Without GIFTCODE_SIGN_KEY nothing is redeemed: no queue, no counts, codes only posted.
  const redeem = me.modules.giftcodeRedeem;
  const query = useGiftCodes(me.modules.giftcodeRedeem);
  const addCode = useAddGiftCode();
  const pauseQueue = usePauseQueue();
  const resumeQueue = useResumeQueue();

  const [status, setStatus] = useState<StatusFilter>('all');
  const [source, setSource] = useState<SourceFilter>('all');
  const [q, setQ] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [pauseOpen, setPauseOpen] = useState(false);

  const codes = useMemo(() => query.data?.codes ?? [], [query.data]);
  // pills count what the other filters leave
  const needle = q.trim().toLowerCase();
  const base = useMemo(
    () =>
      codes.filter(
        (g) =>
          (source === 'all' || g.source === source) && (!needle || g.code.toLowerCase().includes(needle)),
      ),
    [codes, source, needle],
  );
  const filtered = useMemo(
    () => (status === 'all' ? base : base.filter((g) => g.status === status)),
    [base, status],
  );
  const countOf = (k: StatusFilter) =>
    k === 'all' ? base.length : base.filter((g) => g.status === k).length;

  // KPIs: codes first seen this month (UTC) and what happened to their accounts, in the staff member's scope.
  const kpi = useMemo(() => {
    const today = new Date();
    const monthStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1);
    const month = codes.filter((g) => Date.parse(g.firstSeenAt) >= monthStart);
    const sum = emptyCounts();
    for (const g of month) {
      sum.success += g.counts.success;
      sum.already_claimed += g.counts.already_claimed;
      sum.failed += g.counts.failed;
      sum.total += g.counts.total;
    }
    return { codes: month.length, ...sum };
  }, [codes]);
  const waiting = useMemo(() => {
    const active = codes.filter((g) => g.status === 'active');
    return { codes: active.length, accounts: active.reduce((n, g) => n + g.counts.pending, 0) };
  }, [codes]);
  const hidden = codes.reduce((n, g) => n + g.hidden, 0);

  if (query.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (query.isError) return <PageError error={query.error} retry={() => void query.refetch()} />;
  const { queue, scopeTag } = query.data;

  const clearFilters = () => {
    setStatus('all');
    setSource('all');
    setQ('');
  };
  const filtersOn = status !== 'all' || source !== 'all' || q !== '';

  const columns: Column<GiftCode>[] = [
    {
      key: 'code',
      header: 'Code',
      sortValue: (g) => g.code.toLowerCase(),
      render: (g) => (
        <div className="flex items-center gap-1">
          <Link
            to={to('/gift-codes/:code', { code: g.code })}
            className="rounded font-mono text-[14px] font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
          >
            {g.code}
          </Link>
          <CopyCodeButton code={g.code} />
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      sortValue: (g) => giftCodeStatusText(g.status, redeem),
      render: (g) =>
        redeem ? (
          <span className="inline-flex items-center gap-1.5">
            <StatusPill kind="giftcode" value={g.status} />
            {g.status === 'validating' && (
              <Tooltip label="Trying it on the canary account">
                <Loader className="h-3.5 w-3.5 animate-spin text-accent-600" aria-label="Checking" />
              </Tooltip>
            )}
          </span>
        ) : (
          <span className="text-sm text-ink-muted">{giftCodeStatusText(g.status, false)}</span>
        ),
    },
    {
      key: 'source',
      header: 'Source',
      hideBelow: 'md',
      sortValue: (g) => (g.source === 'auto' ? 'Auto' : `Added by ${g.addedBy?.name ?? ''}`),
      render: (g) =>
        g.source === 'auto' ? (
          <span className="whitespace-nowrap">
            Auto<span className="block text-[11px] text-ink-faint">whiteoutsurvival.dev</span>
          </span>
        ) : (
          <span className="whitespace-nowrap">
            {g.addedBy ? `Added by ${g.addedBy.name}` : 'Added by staff'}
          </span>
        ),
    },
    {
      key: 'seen',
      header: 'First seen',
      sortValue: (g) => g.firstSeenAt,
      render: (g) => (
        <span className="whitespace-nowrap">
          {fmtDateTime(g.firstSeenAt)}
          <span className="block text-[11px] text-ink-faint">{fmtRelative(g.firstSeenAt)}</span>
        </span>
      ),
    },
    {
      key: 'accounts',
      header: 'Accounts',
      width: '240px',
      sortValue: (g) => g.counts.total,
      render: (g) => {
        if (!redeem) return <span className="text-xs text-ink-faint">Not redeemed by the bot</span>;
        if (g.counts.total === 0) {
          const why =
            g.status === 'validating'
              ? 'Waiting for the canary account'
              : g.status === 'invalid'
                ? 'Not valid: nothing to redeem'
                : 'No accounts';
          return <span className="text-xs text-ink-faint">{why}</span>;
        }
        return (
          <div className="min-w-[160px] space-y-1.5 py-1">
            <RedemptionBar counts={g.counts} />
            <div className="flex items-center justify-between gap-2">
              <RedemptionCountsLine counts={g.counts} />
              <span className="text-[11px] tabular-nums text-ink-faint">{g.counts.total} total</span>
            </div>
          </div>
        );
      },
    },
    {
      key: 'open',
      header: '',
      width: '48px',
      align: 'right',
      render: (g) => (
        <Link
          to={to('/gift-codes/:code', { code: g.code })}
          aria-label={`Open ${g.code}`}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          <ChevronRight className="h-4 w-4" />
        </Link>
      ),
    },
  ];

  const resume = () =>
    resumeQueue.mutate(undefined, {
      onSuccess: (res) =>
        actionFeedback(
          'Queue resumed',
          'Pending accounts are tried again, with the attempts counted from zero.',
          res,
        ),
      onError: actionFailed,
    });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Gift codes"
        count={codes.length}
        subtitle={
          redeem
            ? 'Codes are shared by every alliance. The bot redeems each one for every account that has gift codes on.'
            : 'Codes are shared by every alliance. The bot posts each new one in #gift-codes.'
        }
        actions={
          <PermissionHint verdict={me.capabilities.addGiftCodes}>
            <Button variant="primary" icon={Plus} onClick={() => setAddOpen(true)}>
              Add a code
            </Button>
          </PermissionHint>
        }
        className="!mb-0"
      />

      {redeem ? (
        <QueueCard
          queue={queue}
          waiting={waiting}
          actions={
            queue.paused ? (
              <PermissionHint verdict={me.capabilities.pauseQueue}>
                <Button variant="primary" icon={Play} onClick={resume} disabled={resumeQueue.isPending}>
                  Resume queue
                </Button>
              </PermissionHint>
            ) : (
              <PermissionHint verdict={me.capabilities.pauseQueue}>
                <Button variant="outline" icon={Pause} onClick={() => setPauseOpen(true)}>
                  Pause queue
                </Button>
              </PermissionHint>
            )
          }
        />
      ) : (
        <p role="status" className="card border-l-4 border-l-accent p-5 text-sm text-ink">
          {GIFTCODE_REDEEM_OFF}
        </p>
      )}

      {redeem && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat icon={Gift} value={kpi.codes} label="Codes this month" dark />
            <Stat icon={CircleCheck} value={kpi.success} label="Redeemed" />
            <Stat icon={Sparkles} value={kpi.already_claimed} label="Already claimed" />
            <Stat icon={CircleX} value={kpi.failed} label="Failed" />
          </div>
          <p className="-mt-2 text-xs text-ink-muted">
            Totals for the codes first seen in {MONTH.format(new Date())}
            {admin ? ', all alliances' : `, accounts of [${scopeTag ?? '?'}]`}. Failed accounts are retried by
            the bot.
          </p>
        </>
      )}

      {!admin && scopeTag !== null && <ScopeNote tag={scopeTag} hidden={hidden} />}

      <section aria-label="Codes" className="space-y-3">
        {redeem && (
          <PillRow label="Filter by status">
            {STATUS_PILLS.map((p) => (
              <FilterPill
                key={p.key}
                active={status === p.key}
                count={countOf(p.key)}
                onClick={() => setStatus(p.key)}
              >
                {p.label}
              </FilterPill>
            ))}
          </PillRow>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <SearchInput value={q} onChange={setQ} placeholder="Search a code" />
          <label className="flex items-center gap-2 text-[13px] text-ink-muted">
            Source
            <select
              className="input h-10 w-auto"
              value={source}
              onChange={(e) => setSource(e.target.value as SourceFilter)}
            >
              <option value="all">All</option>
              <option value="auto">Auto</option>
              <option value="manual">Added by staff</option>
            </select>
          </label>
          {filtersOn && (
            <button type="button" className="btn-ghost btn-sm" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
        {redeem && <RedemptionLegend />}

        <DataTable
          rows={filtered}
          columns={columns}
          rowKey={(g) => g.code}
          pageSize={20}
          initialSort={{ key: 'seen', dir: 'desc' }}
          onRowClick={(g) => navigate(to('/gift-codes/:code', { code: g.code }))}
          empty={
            codes.length === 0 ? (
              <EmptyState
                icon={Gift}
                title="No gift codes yet"
                text="Codes appear here when the bot finds one or an R4 adds it."
              />
            ) : (
              <EmptyState
                icon={Search}
                title="No code matches"
                text="Try another status or clear the search."
                action={
                  <Button variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                }
              />
            )
          }
        />
        {codes.some((g) => g.source === 'auto') && (
          <p className="text-xs text-ink-muted">Auto codes come from whiteoutsurvival.dev.</p>
        )}
      </section>

      <AddCodeModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        paused={queue.paused}
        pending={addCode.isPending}
        onAdd={(code, fail) =>
          addCode.mutate(
            { code },
            {
              onSuccess: (res) => {
                setAddOpen(false);
                if (res.added) {
                  actionFeedback(
                    `Code ${res.code.code} added`,
                    res.paused
                      ? 'The queue is paused: codes are redeemed when an Admin resumes it.'
                      : redeem
                        ? 'Checking it on the canary account.'
                        : 'Posted in #gift-codes.',
                    res,
                  );
                } else feedback(`Code ${res.code.code} is already known`, res.message, 'info');
              },
              // A code the bot refuses (422): its message under the field.
              onError: (err) =>
                err instanceof ApiError && err.status === 422 ? fail(err.message) : actionFailed(err),
            },
          )
        }
      />
      <PauseModal
        open={pauseOpen}
        onClose={() => setPauseOpen(false)}
        pending={pauseQueue.isPending}
        onPause={(note, paused) =>
          pauseQueue.mutate(
            { note },
            {
              onSuccess: () => {
                paused();
                setPauseOpen(false);
                feedback('Queue paused', note, 'warning');
              },
              onError: actionFailed,
            },
          )
        }
      />
    </div>
  );
}

// ---------- stat tile (label never truncated) ----------
function Stat({
  icon: Icon,
  value,
  label,
  dark,
}: {
  icon: LucideIcon;
  value: number;
  label: string;
  dark?: boolean;
}) {
  return (
    <div className="card flex items-center gap-3 p-4 sm:gap-4 sm:p-5">
      <span
        className={clsx(
          'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl sm:h-12 sm:w-12',
          dark ? 'bg-primary text-accent' : 'bg-accent-50 text-primary',
        )}
      >
        <Icon className="h-5 w-5" />
      </span>
      <div className="min-w-0">
        <div className="font-display text-2xl font-bold leading-none tabular-nums text-ink sm:text-[28px]">
          {value}
        </div>
        <div className="mt-1 text-[13px] leading-tight text-ink-muted">{label}</div>
      </div>
    </div>
  );
}

// ---------- queue card ----------
function QueueCard({
  queue,
  waiting,
  actions,
}: {
  queue: GiftCodeQueue;
  waiting: { codes: number; accounts: number };
  actions: ReactNode;
}) {
  const { paused, pausedAt, pausedReason, sourceFailures, nextSourceReadAt } = queue;
  const accounts = `${waiting.accounts} ${waiting.accounts === 1 ? 'account is' : 'accounts are'}`;
  const across = `${waiting.codes} ${waiting.codes === 1 ? 'code' : 'codes'}`;
  return (
    <section
      aria-label="Queue"
      className={clsx(
        'card flex flex-col gap-4 border-l-4 p-5 sm:flex-row sm:items-center',
        paused ? 'border-amber-400/70 border-l-amber-500 bg-warning/30' : 'border-l-success',
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-4">
        <span
          className={clsx(
            'flex h-12 w-12 shrink-0 items-center justify-center rounded-xl',
            paused ? 'bg-warning text-amber-800' : 'bg-success/10 text-success',
          )}
        >
          {paused ? <Pause className="h-5 w-5" /> : <Radio className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-semibold text-ink">Queue</h2>
            <span
              className={clsx(
                'chip font-semibold',
                paused ? 'bg-amber-400 text-amber-900' : 'bg-success/10 text-[#1c7a4c]',
              )}
            >
              <span
                className={clsx('h-1.5 w-1.5 rounded-full', paused ? 'bg-amber-600' : 'bg-success')}
                aria-hidden
              />
              {paused ? 'Paused' : 'Running'}
            </span>
          </div>
          {paused ? (
            <>
              <p className="text-sm text-ink">
                The queue is paused: codes are redeemed when an Admin resumes it.
                {waiting.accounts > 0 && (
                  <>
                    {' '}
                    {accounts} on hold across {across}.
                  </>
                )}
              </p>
              <p className="text-[13px] text-ink-muted">
                {pausedReason ? (
                  <>
                    Reason: <span className="text-ink">{pausedReason}</span>
                  </>
                ) : (
                  'No reason given'
                )}
                {pausedAt && (
                  <>
                    {' '}
                    · since {fmtDateTime(pausedAt)} ({fmtRelative(pausedAt)})
                  </>
                )}
              </p>
            </>
          ) : (
            <p className="text-sm text-ink">
              {waiting.accounts > 0 ? (
                <>
                  {accounts} waiting across {across}.
                </>
              ) : (
                'Nothing is waiting: every code is up to date.'
              )}
            </p>
          )}
          <p className="text-xs text-ink-muted">
            Checks whiteoutsurvival.dev every 20 minutes
            {nextSourceReadAt && <> · next {fmtTime(nextSourceReadAt)}</>}
            {sourceFailures > 0 && (
              <> · the last {sourceFailures === 1 ? 'read' : `${sourceFailures} reads`} did not answer</>
            )}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </section>
  );
}

// ---------- add a code ----------
function AddCodeModal({
  open,
  onClose,
  onAdd,
  paused,
  pending,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (code: string, fail: (message: string) => void) => void;
  paused: boolean;
  pending: boolean;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | undefined>();
  const close = () => {
    setValue('');
    setError(undefined);
    onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const code = value.replace(/\s+/g, '');
    // Only an empty field here: the rules of a code are the bot's, its answer shows under the field.
    if (!code) {
      setError('Type a gift code.');
      return;
    }
    setError(undefined);
    onAdd(code, (message) => setError(message));
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title="Add a code"
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="add-code-form" icon={Plus} disabled={pending}>
            Add code
          </Button>
        </>
      }
    >
      <form id="add-code-form" onSubmit={submit} className="space-y-3" noValidate>
        <Input
          label="Gift code"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (error) setError(undefined);
          }}
          error={error}
          autoFocus
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="VAX5g254j"
          className="[&_input]:font-mono [&_input]:text-base"
          hint="3-32 letters and digits. Upper and lower case count."
        />
        <p className="text-[13px] text-ink-muted">
          The bot tries it on one account first, then redeems it for everyone with gift codes on.
        </p>
        {paused && (
          <p className="rounded-xl bg-amber-400/20 px-3 py-2 text-[13px] text-ink">
            The queue is paused: codes are redeemed when an Admin resumes it.
          </p>
        )}
      </form>
    </Modal>
  );
}

// ---------- pause the queue ----------
function PauseModal({
  open,
  onClose,
  onPause,
  pending,
}: {
  open: boolean;
  onClose: () => void;
  /** `paused` clears the reason: called on success only, a failed request keeps what the Admin wrote. */
  onPause: (note: string, paused: () => void) => void;
  pending: boolean;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | undefined>();
  const close = () => {
    setReason('');
    setError(undefined);
    onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const note = reason.trim();
    if (!note) {
      setError('Write a short reason so the other Admins know why.');
      return;
    }
    setError(undefined);
    onPause(note, () => setReason(''));
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title="Pause the queue"
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="pause-queue-form" icon={Pause} disabled={pending}>
            Pause queue
          </Button>
        </>
      }
    >
      <form id="pause-queue-form" onSubmit={submit} className="space-y-3" noValidate>
        <p className="text-[13px] text-ink-muted">
          Nothing is redeemed while the queue is paused. Codes found in the meantime wait their turn.
        </p>
        <Textarea
          label="Reason"
          value={reason}
          rows={3}
          maxLength={200}
          autoFocus
          placeholder="Waiting for the in-game code reset"
          onChange={(e) => {
            setReason(e.target.value);
            if (error) setError(undefined);
          }}
          error={error}
          hint="Shown on the queue card, in #bot-log and in Activity."
        />
      </form>
    </Modal>
  );
}
