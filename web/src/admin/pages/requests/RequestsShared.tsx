/** Pieces shared by Requests and Add member: the account line of the review card and the list of effects. */
import type { ReactNode } from 'react';
import { isRank } from '@admin/lib/members';
import { FurnaceLabel, RankChip } from '@admin/domain';

/** A request waiting this long needs a look (as in the alerts of the server). */
export const OVERDUE_HOURS = 48;

/** The account fields of the review card and of the Add member preview. */
export interface AccountView {
  fid: string;
  nickname: string;
  furnaceLevel: number | null;
  state: number | null;
  dataSource: 'whiteoutstats' | 'manual';
  ingameAllianceTag: string | null;
  ingameRank: string | null;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wide text-ink-faint">{label}</dt>
      <dd className="mt-0.5 min-w-0 truncate text-sm text-ink">{children}</dd>
    </div>
  );
}

/** Nickname, Player ID, Furnace, State, In game: the account line of the bot's review card. */
export function AccountLine({ acc }: { acc: AccountView }) {
  const rank = acc.ingameRank;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
      <Field label="Nickname">
        <span className="font-medium">{acc.nickname}</span>
      </Field>
      <Field label="Player ID">
        <span className="font-mono text-[13px]">{acc.fid}</span>
      </Field>
      <Field label="Furnace">
        <FurnaceLabel level={acc.furnaceLevel} />
      </Field>
      <Field label="State">{acc.state ?? <span className="text-ink-faint">?</span>}</Field>
      <Field label="In game">
        {acc.ingameAllianceTag ? (
          <span className="inline-flex items-center gap-1.5">
            <span className="font-mono text-[13px]">[{acc.ingameAllianceTag}]</span>
            {rank &&
              (isRank(rank) ? <RankChip rank={rank} size="sm" /> : <span className="text-xs">{rank}</span>)}
          </span>
        ) : acc.dataSource === 'manual' ? (
          <span className="text-ink-faint">Unknown</span>
        ) : (
          <span className="text-ink-muted">No alliance</span>
        )}
      </Field>
    </dl>
  );
}

/** What a confirmation does, as the bot does it. */
export function Effects({ items }: { items: string[] }) {
  return (
    <ul className="mt-4 space-y-1.5 rounded-xl bg-surface-muted p-3.5 text-[13px] text-ink-muted">
      {items.map((t) => (
        <li key={t} className="flex gap-2">
          <span aria-hidden className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-ink-faint" />
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
}
