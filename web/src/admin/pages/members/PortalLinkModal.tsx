/**
 * The personal link to the portal of a member (the personal link route, and Add member without Discord). The url is shown only here, held by the page
 * that opened the modal while it is open; on close the page resets the mutation that brought it, which has gcTime 0, so
 * the MutationCache does not keep it either. A click outside or Escape closes it too.
 */
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import type { PortalLinkResult } from '@api/admin';
import { feedback } from '@admin/store/ui';
import { fmtDateTime } from '@shared/lib/format';
import { Button, Modal } from '@shared/ui';

export function PortalLinkModal({ link, onClose }: { link: PortalLinkResult | null; onClose: () => void }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setDone(true);
      feedback('Link copied', undefined, 'info');
    } catch {
      feedback('Could not copy the link', 'Select it and copy it by hand.', 'warning');
    }
  };
  const close = () => {
    setDone(false);
    onClose();
  };
  return (
    <Modal
      open={link !== null}
      onClose={close}
      title="Personal link to the portal"
      footer={<Button onClick={close}>Done</Button>}
    >
      {link && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <input
              readOnly
              aria-label="Personal link"
              value={link.url}
              onFocus={(e) => e.currentTarget.select()}
              className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-surface-muted px-3 font-mono text-[13px] text-ink"
            />
            <Button variant="outline" icon={done ? Check : Copy} onClick={() => void copy()}>
              Copy
            </Button>
          </div>
          <p className="text-[13px] text-ink-muted">
            It works once and expires on {fmtDateTime(link.expiresAt)}. Send it only to this player: whoever
            opens it signs in as them.
          </p>
        </div>
      )}
    </Modal>
  );
}
