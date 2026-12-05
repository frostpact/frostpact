import { Check, Lock } from 'lucide-react';
import type { PortalForum, PortalForumSort, PortalForumTag, PortalForumView } from '@api/portal';
import { useT } from '@portal/i18n';
import { MAX_POST_TAGS } from '@portal/lib/postDraft';
import { toggleTag, type ForumChoice } from '@portal/lib/forums';
import { plainText } from '@portal/lib/tickets';
import { BottomSheet } from '../chat/MessageMenu';

const SORTS = ['activity', 'created'] as const satisfies readonly PortalForumSort[];
const VIEWS = ['list', 'gallery'] as const satisfies readonly PortalForumView[];

export const chip = (on: boolean) =>
  `inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
    on ? 'border-primary bg-primary text-white' : 'border-line bg-surface text-ink'
  }`;

/** The tags to filter by, in a row that scrolls: pressed or not (aria-pressed and a check), All takes them away. */
export function TagFilter({
  tags,
  chosen,
  onChange,
}: {
  tags: readonly PortalForumTag[];
  chosen: readonly string[];
  onChange: (tags: string[]) => void;
}) {
  const t = useT();
  const all = chosen.length === 0;
  return (
    <div role="group" aria-label={t('forums.tags')} className="flex gap-2 overflow-x-auto pb-1">
      <button type="button" aria-pressed={all} className={chip(all)} onClick={() => onChange([])}>
        {all && <Check size={14} aria-hidden="true" />}
        {t('forums.allTags')}
      </button>
      {tags.map((tag) => {
        const on = chosen.includes(tag.id);
        return (
          <button
            key={tag.id}
            type="button"
            aria-pressed={on}
            className={chip(on)}
            onClick={() => onChange(toggleTag(chosen, tag.id))}
          >
            {on && <Check size={14} aria-hidden="true" />}
            {tag.emoji !== null && <span aria-hidden="true">{tag.emoji}</span>}
            <bdi>{plainText(tag.name)}</bdi>
          </button>
        );
      })}
    </div>
  );
}

const OPTION = 'flex min-h-12 items-center gap-3 rounded-lg px-3 text-base hover:bg-surface-muted';
const LEGEND = 'px-3 pb-1 text-xs font-semibold tracking-wide text-ink-muted uppercase';

/** The order of the posts and, for a forum (a media channel is always a gallery), the view. */
export function ForumOptions({
  forum,
  sort,
  view,
  onChange,
  onClose,
}: {
  forum: Pick<PortalForum, 'type'>;
  sort: PortalForumSort;
  view: PortalForumView;
  onChange: (patch: Partial<ForumChoice>) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <BottomSheet title={t('forums.options')} onClose={onClose}>
      <fieldset className="space-y-1">
        <legend className={LEGEND}>{t('forums.sort')}</legend>
        {SORTS.map((s) => (
          <label key={s} className={OPTION}>
            <input
              type="radio"
              name="forum-sort"
              checked={sort === s}
              onChange={() => onChange({ sort: s })}
            />
            {t(`forums.sort.${s}`)}
          </label>
        ))}
      </fieldset>
      {forum.type === 'forum' && (
        <fieldset className="mt-3 space-y-1">
          <legend className={LEGEND}>{t('forums.view')}</legend>
          {VIEWS.map((v) => (
            <label key={v} className={OPTION}>
              <input
                type="radio"
                name="forum-view"
                checked={view === v}
                onChange={() => onChange({ view: v })}
              />
              {t(`forums.view.${v}`)}
            </label>
          ))}
        </fieldset>
      )}
    </BottomSheet>
  );
}

/** The tags of a new post or of an edit: pressed or not, five at most, a moderated one marked with its lock. */
export function TagChooser({
  tags,
  chosen,
  onChange,
}: {
  tags: readonly PortalForumTag[];
  chosen: readonly string[];
  onChange: (tags: string[]) => void;
}) {
  const t = useT();
  return (
    <div className="flex flex-wrap gap-2">
      {tags.map((tag) => {
        const on = chosen.includes(tag.id);
        return (
          <button
            key={tag.id}
            type="button"
            aria-pressed={on}
            disabled={!on && chosen.length >= MAX_POST_TAGS}
            className={`${chip(on)} disabled:opacity-40`}
            onClick={() => onChange(toggleTag(chosen, tag.id))}
          >
            {tag.emoji !== null && <span aria-hidden="true">{tag.emoji}</span>}
            <bdi>{plainText(tag.name)}</bdi>
            {tag.moderated && <Lock size={12} role="img" aria-label={t('forums.moderatedTag')} />}
          </button>
        );
      })}
    </div>
  );
}
