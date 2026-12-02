/** "Move to another alliance" dialog (bot: /member transfer); the destinations are the server's `transferTo`. */
import { useEffect, useState } from 'react';
import { ArrowRightLeft, Info } from 'lucide-react';
import type { Alliance, MemberRow } from '@api/admin';
import { MemberAvatar, RankChip } from '@admin/domain';
import { Modal, Select } from '@shared/ui';

export interface MembersListMoveProps {
  row: MemberRow | null;
  from: Alliance | undefined;
  destinations: Alliance[];
  busy: boolean;
  onClose: () => void;
  onConfirm: (toAllianceId: string) => void;
}

export function MembersListMove({ row, from, destinations, busy, onClose, onConfirm }: MembersListMoveProps) {
  const [dest, setDest] = useState('');
  const rowId = row?.member.id;
  useEffect(() => {
    if (rowId) setDest(destinations[0]?.id ?? '');
  }, [rowId, destinations]);
  const target = destinations.find((a) => a.id === dest);
  return (
    <Modal
      open={!!row}
      onClose={onClose}
      title="Move to another alliance"
      size="sm"
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!target || busy}
            onClick={() => target && onConfirm(target.id)}
          >
            <ArrowRightLeft className="h-4 w-4" aria-hidden />
            Move member
          </button>
        </>
      }
    >
      {row && (
        <div className="space-y-4">
          <div className="flex items-center gap-3 rounded-xl border border-line p-3">
            <MemberAvatar name={row.nickname} size="md" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold text-ink">{row.nickname}</div>
              <div className="text-xs text-ink-muted">Now in [{from?.tag ?? '?'}]</div>
            </div>
            <RankChip rank={row.member.rank} />
          </div>
          <Select
            label="Destination"
            value={dest}
            onChange={(e) => setDest(e.target.value)}
            options={destinations.map((a) => ({ value: a.id, label: `[${a.tag}] ${a.name}` }))}
          />
          <div className="flex gap-2.5 rounded-xl bg-warning p-3 text-[13px] text-amber-800">
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p className="m-0">
              The rank goes back to <strong>R1</strong> and the staff of{' '}
              {target ? `[${target.tag}]` : 'the destination'} is notified. Roles and the Discord nickname are
              updated.
            </p>
          </div>
        </div>
      )}
    </Modal>
  );
}

export default MembersListMove;
