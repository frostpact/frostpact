import { ThumbsDown, ThumbsUp } from 'lucide-react';
import type { PortalSuggestion, PortalVote } from '@api/portal';
import { useVote } from '@portal/api/suggestions';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { useT } from '@portal/i18n';
import { voteAfter } from '@portal/lib/suggestions';

/**
 * The two vote buttons of a suggestion. The same button again takes the vote away. While a request is out the buttons
 * stay (aria-disabled, not disabled: the focus is not lost) and a press does nothing.
 */
export default function Votes({ suggestion }: { suggestion: PortalSuggestion }) {
  const t = useT();
  const vote = useVote(suggestion.id);
  const locked = !suggestion.canVote || vote.isPending;
  const press = (value: PortalVote) => {
    if (locked) return;
    vote.mutate(voteAfter(suggestion.myVote, value));
  };
  const cls = (on: boolean) =>
    `inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-semibold ${
      on ? 'border-primary bg-primary/10 text-primary dark:text-white' : 'border-line text-ink'
    } ${locked ? 'opacity-60' : ''}`;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={suggestion.myVote === 1}
          aria-disabled={locked}
          className={cls(suggestion.myVote === 1)}
          onClick={() => press(1)}
        >
          <ThumbsUp size={16} aria-hidden="true" />
          {t('suggestions.up', { count: suggestion.up })}
        </button>
        <button
          type="button"
          aria-pressed={suggestion.myVote === -1}
          aria-disabled={locked}
          className={cls(suggestion.myVote === -1)}
          onClick={() => press(-1)}
        >
          <ThumbsDown size={16} aria-hidden="true" />
          {t('suggestions.down', { count: suggestion.down })}
        </button>
      </div>
      <Alert text={vote.isError ? portalErrorText(vote.error, t) : undefined} />
    </div>
  );
}
