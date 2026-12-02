import { useState } from 'react';
import { actionFailed, actionFeedback, useSilenceMember } from '@admin/api/mutations';
import { Button, Modal, Select, Textarea } from '@shared/ui';

const DURATIONS = [
  { value: '10', label: '10 minutes' },
  { value: '60', label: '1 hour' },
  { value: '1440', label: '1 day' },
  { value: '10080', label: '1 week' },
];
const MAX_REASON = 200;

/** Silences a member without Discord in the portal chat: for how long, and why (the reason is mandatory). */
export function SilenceModal({
  memberId,
  open,
  onClose,
}: {
  memberId: string;
  open: boolean;
  onClose: () => void;
}) {
  const silence = useSilenceMember();
  const [minutes, setMinutes] = useState('60');
  const [reason, setReason] = useState('');
  const close = () => {
    if (silence.isPending) return;
    setReason('');
    onClose();
  };
  const valid = reason.trim().length > 0 && reason.length <= MAX_REASON;

  return (
    <Modal
      open={open}
      onClose={close}
      title="Silence in the portal"
      closeDisabled={silence.isPending}
      footer={
        <>
          <Button variant="outline" onClick={close} disabled={silence.isPending}>
            Cancel
          </Button>
          <Button
            loading={silence.isPending}
            disabled={!valid}
            onClick={() =>
              silence.mutate(
                { id: memberId, minutes: Number(minutes), reason: reason.trim() },
                {
                  onSuccess: (res) => {
                    setReason('');
                    onClose();
                    actionFeedback(res.message, undefined, res);
                  },
                  onError: (err) => actionFailed(err),
                },
              )
            }
          >
            Silence
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[13px] text-ink-muted">
          They can still read the chat and answer events, but can't write until then.
        </p>
        <Select
          label="For how long"
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
          options={DURATIONS}
          disabled={silence.isPending}
        />
        <Textarea
          label="Reason"
          value={reason}
          maxLength={MAX_REASON}
          rows={3}
          required
          onChange={(e) => setReason(e.target.value)}
          disabled={silence.isPending}
        />
      </div>
    </Modal>
  );
}
