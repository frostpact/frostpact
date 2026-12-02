import { useState } from 'react';
import type { PortalSuggestion, PortalSuggestionStatus } from '@api/portal';
import { useSetSuggestionStatus } from '@portal/api/suggestions';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { SUGGESTION_LIMITS, suggestionStatusKey } from '@portal/lib/suggestions';
import Button from '@shared/ui/Button';
import Textarea from '@shared/ui/Textarea';
import { BottomSheet } from '../chat/MessageMenu';

const STATUSES: PortalSuggestionStatus[] = ['open', 'under_review', 'accepted', 'rejected', 'done'];

/** The status of a suggestion and the reason for it, as the buttons of Discord have them. */
export default function StatusSheet({
  suggestion,
  onClose,
}: {
  suggestion: PortalSuggestion;
  onClose: () => void;
}) {
  const t = useT();
  const save = useSetSuggestionStatus(suggestion.id);
  const [status, setStatus] = useState<PortalSuggestionStatus>(suggestion.status);
  const [reason, setReason] = useState('');
  return (
    <BottomSheet title={t('suggestions.changeStatus')} onClose={onClose}>
      <div className="space-y-3 p-3">
        <fieldset className="space-y-1">
          <legend className="mb-1 text-sm font-semibold text-ink">{t('suggestions.filterStatus')}</legend>
          {STATUSES.map((s) => (
            <label key={s} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-ink">
              <input
                type="radio"
                name="suggestion-status"
                value={s}
                checked={status === s}
                onChange={() => setStatus(s)}
                className="h-4 w-4 accent-primary"
              />
              {t(suggestionStatusKey(s))}
            </label>
          ))}
        </fieldset>
        <Textarea
          label={t('suggestions.reasonOptional')}
          value={reason}
          maxLength={SUGGESTION_LIMITS.reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <Alert text={save.isError ? portalErrorText(save.error, t) : undefined} />
        <Button
          className="min-h-11 w-full"
          loading={save.isPending}
          onClick={() => save.mutate({ status, reason: reason.trim() }, { onSuccess: onClose })}
        >
          {t('suggestions.save')}
        </Button>
      </div>
    </BottomSheet>
  );
}
