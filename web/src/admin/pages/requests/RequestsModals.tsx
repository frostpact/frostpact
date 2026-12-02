/** Approve and Reject dialogs of a request: the same effects as the buttons of the review card. */
import { useState } from 'react';
import { Check, X } from 'lucide-react';
import type { Alliance, Rank, RequestRow } from '@api/admin';
import { actionFailed, actionFeedback, useApprove, useReject } from '@admin/api/mutations';
import { rankLimitHint } from '@admin/lib/members';
import { Button, Modal, Select, Textarea } from '@shared/ui';
import { Effects } from './RequestsShared';

/** The text of the bot (membersStrings.invalidReason): the server checks it again. */
const REASON_ERROR = 'The reason must be 1–300 characters.';

export interface RequestDialogProps {
  open: boolean;
  onClose: () => void;
  row: RequestRow;
  alliance: Alliance | undefined;
}

export function ApproveModal({ open, onClose, row, alliance }: RequestDialogProps) {
  const approve = useApprove();
  const { member, account, ranks } = row;
  const [rank, setRank] = useState<Rank>(row.suggested);
  const tag = alliance?.tag ?? '?';
  const nick = account?.nickname ?? member.discordName;
  const confirm = () =>
    approve.mutate(
      { id: member.id, rank },
      {
        onSuccess: (res) => {
          actionFeedback(
            `${nick} approved in ${tag} as ${rank}.`,
            'Roles, nickname, welcome message and DM are on their way.',
            res,
          );
          onClose();
        },
        onError: actionFailed,
      },
    );
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Approve ${nick}`}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Check} onClick={confirm} disabled={ranks.length === 0} loading={approve.isPending}>
            Approve as {rank}
          </Button>
        </>
      }
    >
      <p className="mb-4 text-ink-muted">
        @{member.discordName} asked to join {tag}. Choose the rank to give.
      </p>
      <Select
        label="Rank"
        value={rank}
        onChange={(e) => setRank(e.target.value as Rank)}
        options={ranks.map((r) => ({
          value: r,
          label: r === account?.ingameRank ? `${r} (rank in game)` : r,
        }))}
        hint={rankLimitHint(ranks)}
      />
      <Effects
        items={[
          `Discord roles are set for ${rank} and the Guest role is removed.`,
          `Nickname becomes [${tag}] ${nick}.`,
          `A welcome message is posted in #${tag.toLowerCase()}-chat.`,
          'The player gets a DM.',
          'Gift codes are switched on for the account.',
        ]}
      />
    </Modal>
  );
}

export function RejectModal({ open, onClose, row }: RequestDialogProps) {
  const reject = useReject();
  const { member, account } = row;
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const nick = account?.nickname ?? member.discordName;
  const len = reason.trim().length;
  const invalid = len < 1 || len > 300;
  const confirm = () => {
    setTried(true);
    if (invalid) return;
    reject.mutate(
      { id: member.id, reason: reason.trim() },
      {
        onSuccess: (res) => {
          actionFeedback(`Request from ${nick} rejected.`, 'The player gets a DM with the reason.', res);
          onClose();
        },
        onError: actionFailed,
      },
    );
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Reject ${nick}`}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" icon={X} onClick={confirm} loading={reject.isPending}>
            Reject request
          </Button>
        </>
      }
    >
      <p className="mb-4 text-ink-muted">@{member.discordName} will see the reason you write here.</p>
      <Textarea
        label="Reason"
        rows={4}
        value={reason}
        maxLength={400}
        placeholder="For example: not in our alliance in game."
        onChange={(e) => setReason(e.target.value)}
        error={tried && invalid ? REASON_ERROR : undefined}
        hint={`${len}/300`}
      />
      <Effects
        items={[
          'The player gets a DM with your reason and the time they can try again.',
          'They can register again after 24 h.',
          'The account data of the request is deleted.',
        ]}
      />
    </Modal>
  );
}
