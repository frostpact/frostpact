/**
 * Diplomats (/diplomats): everyone in the server with the Diplomat role, of any
 * alliance or state, members or not. R5 of any alliance and Admins give and take the role with the rule of
 * /member diplomat; the rest of the staff sees the list only.
 */
import { useState } from 'react';
import { Handshake, ShieldOff, UserPlus, X } from 'lucide-react';
import type { DiplomatRow } from '@api/admin';
import { actionFailed, actionFeedback, useSetDiplomatRole } from '@admin/api/mutations';
import { useDiplomats } from '@admin/api/queries';
import { AllianceTag, MemberAvatar, PermissionHint } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import { diplomatStatus } from '@admin/lib/members';
import { useScope } from '@admin/lib/scope';
import { Button, ConfirmDialog, EmptyState, PageHeader, Skeleton } from '@shared/ui';
import { DiscordUserPicker } from '@admin/pages/members/AddMemberParts';

/** A change to confirm: give (on) or take the role of a user. */
interface Ask {
  on: boolean;
  userId: string;
  name: string;
}

/** The alliance of a member as its tag, else the status of the registration ("Not a member" without one). */
function Place({ row, showName }: { row: DiplomatRow; showName?: boolean }) {
  const { alliance } = useScope();
  if (!row.alliance) return <span className="text-[13px] text-ink-muted">{diplomatStatus(row)}</span>;
  const known = alliance(row.alliance.id);
  if (known) return <AllianceTag alliance={known} showName={showName} />;
  return <span className="font-mono text-[11px] font-semibold text-primary">[{row.alliance.tag}]</span>;
}

function Name({ row }: { row: DiplomatRow }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <MemberAvatar name={row.discordName} size="md" />
      <span className="min-w-0">
        <span className="block truncate font-semibold text-ink">{row.discordName}</span>
        <span className="block truncate text-[12px] text-ink-muted">@{row.username}</span>
      </span>
    </span>
  );
}

export default function DiplomatsPage() {
  const query = useDiplomats();
  const setRole = useSetDiplomatRole();
  const [adding, setAdding] = useState(false);
  // The dialog keeps the last change asked while it closes.
  const [ask, setAsk] = useState<Ask | null>(null);
  const [asking, setAsking] = useState(false);

  if (query.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  if (query.isError) return <PageError error={query.error} retry={() => void query.refetch()} />;

  const { diplomats, assign } = query.data;
  const holders = new Set(diplomats.map((d) => d.id));
  const open = (next: Ask) => {
    setAsk(next);
    setAsking(true);
  };
  const change = ({ on, userId, name }: Ask) =>
    setRole.mutate(
      { userId, on },
      {
        onSuccess: (res) => {
          if (on) setAdding(false);
          actionFeedback(
            on ? 'Diplomat role given' : 'Diplomat role taken',
            on ? `${name} is now a Diplomat.` : `${name} is no longer a Diplomat.`,
            res,
          );
        },
        onError: actionFailed,
      },
    );
  const remove = (row: DiplomatRow) => (
    <Button
      variant="outline"
      size="sm"
      icon={ShieldOff}
      onClick={() => open({ on: false, userId: row.id, name: row.discordName })}
      disabled={setRole.isPending}
    >
      Remove
    </Button>
  );

  return (
    <div>
      <PageHeader
        title="Diplomats"
        count={diplomats.length}
        subtitle="Everyone in the server with the Diplomat role, members or not."
        actions={
          <PermissionHint verdict={assign}>
            <Button icon={UserPlus} onClick={() => setAdding(true)} disabled={adding}>
              Add diplomat
            </Button>
          </PermissionHint>
        }
      />

      {adding && assign.ok && (
        <section aria-label="Add diplomat" className="card mb-4 p-4 sm:p-5">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <DiscordUserPicker
                value={null}
                disabled={setRole.isPending}
                onChange={(user) => {
                  if (user) open({ on: true, userId: user.id, name: user.discordName });
                }}
                unavailable={(user) => (holders.has(user.id) ? 'Already a Diplomat' : null)}
              />
            </div>
            <Button variant="ghost" icon={X} className="mt-6" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </section>
      )}

      {diplomats.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={Handshake}
            title="No diplomats yet."
            text="Diplomats of other alliances and states show up here once they have the Diplomat role."
          />
        </div>
      ) : (
        <>
          {/* Tablet and desktop: a table */}
          <div className="card hidden overflow-hidden sm:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
                  <th scope="col" className="py-3 pl-5 pr-3">
                    Diplomat
                  </th>
                  <th scope="col" className="px-3 py-3">
                    Alliance or status
                  </th>
                  {assign.ok && (
                    <th scope="col" className="py-3 pl-3 pr-5 text-right">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {diplomats.map((d) => (
                  <tr key={d.id} aria-label={d.discordName} className="border-b border-line last:border-0">
                    <td className="py-3 pl-5 pr-3 align-middle">
                      <Name row={d} />
                    </td>
                    <td className="px-3 align-middle">
                      <Place row={d} showName />
                    </td>
                    {assign.ok && <td className="py-3 pl-3 pr-5 text-right align-middle">{remove(d)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Phone: one card per diplomat */}
          <ul className="m-0 flex list-none flex-col gap-2 p-0 sm:hidden">
            {diplomats.map((d) => (
              <li key={d.id} aria-label={d.discordName} className="card flex items-center gap-3 p-3">
                <span className="min-w-0 flex-1">
                  <Name row={d} />
                  <span className="mt-2 block pl-12">
                    <Place row={d} />
                  </span>
                </span>
                {assign.ok && remove(d)}
              </li>
            ))}
          </ul>
        </>
      )}

      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => {
          if (ask) change(ask);
        }}
        danger={ask?.on === false}
        title={ask?.on === false ? 'Remove diplomat' : 'Add diplomat'}
        confirmLabel={ask?.on === false ? 'Take the role' : 'Give the role'}
        text={
          ask === null
            ? ''
            : ask.on
              ? `Give the Diplomat role to ${ask.name}?`
              : `Take the Diplomat role from ${ask.name}?`
        }
      />
    </div>
  );
}
