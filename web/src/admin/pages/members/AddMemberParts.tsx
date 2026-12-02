/**
 * Pieces of the Add member flow (/member add): the picker of the server's users (also used by Add diplomat) and the
 * preview of the DM.
 */
import { useState } from 'react';
import clsx from 'clsx';
import { X } from 'lucide-react';
import type { DiscordUser } from '@api/admin';
import { useDiscordUsers } from '@admin/api/queries';
import { Logo, MemberAvatar } from '@admin/domain';
import { MEMBER_STATUS_LABEL } from '@admin/domain/labels';
import { brand } from '@shared/lib/brand';
import { useDebounced } from '@shared/lib/useDebounced';
import { Input } from '@shared/ui';

/** Add member: a member who is already approved cannot be picked (the server refuses it as addAlreadyMember). */
const alreadyMember = (user: DiscordUser) => (user.memberStatus === 'approved' ? 'Already a member' : null);

/**
 * "Discord user": a search of the server's users (the user search, from 2 characters), one to pick. `unavailable` gives why a
 * user cannot be picked, shown next to the name (default: an approved member); the other statuses are shown.
 */
export function DiscordUserPicker({
  value,
  onChange,
  disabled,
  unavailable = alreadyMember,
}: {
  value: DiscordUser | null;
  onChange: (user: DiscordUser | null) => void;
  disabled?: boolean;
  unavailable?: (user: DiscordUser) => string | null;
}) {
  const [text, setText] = useState('');
  const search = useDebounced(text.trim(), 200);
  const users = useDiscordUsers(search);
  const list = search.length >= 2 ? (users.data ?? []) : [];

  if (value) {
    return (
      <div>
        <span className="label">Discord user</span>
        <div className="flex h-10 items-center gap-2 rounded-xl border border-line bg-surface-muted px-2.5">
          <MemberAvatar name={value.discordName} size="sm" />
          <span className="min-w-0 flex-1 truncate text-sm text-ink">
            <span className="font-medium">{value.discordName}</span>{' '}
            <span className="text-ink-muted">@{value.username}</span>
          </span>
          {!disabled && (
            <button
              type="button"
              onClick={() => onChange(null)}
              aria-label="Pick another user"
              className="rounded-md p-1 text-ink-faint hover:bg-surface hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="relative">
      <Input
        label="Discord user"
        placeholder="Name or @username"
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value.replace(/^@+/, ''))}
        hint={users.error ? users.error.message : 'Type at least 2 characters of a server member’s name.'}
        autoComplete="off"
        role="combobox"
        aria-expanded={list.length > 0}
        aria-controls="discord-users"
      />
      {list.length > 0 && (
        <ul
          id="discord-users"
          role="listbox"
          aria-label="Server members"
          className="absolute left-0 right-0 top-[68px] z-20 max-h-72 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pop"
        >
          {list.map((u) => {
            const blocked = unavailable(u);
            const taken = blocked !== null;
            const note = blocked ?? (u.memberStatus ? MEMBER_STATUS_LABEL[u.memberStatus] : null);
            return (
              <li key={u.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  aria-disabled={taken}
                  disabled={taken}
                  onClick={() => {
                    onChange(u);
                    setText('');
                  }}
                  className={clsx(
                    'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm',
                    taken ? 'cursor-not-allowed opacity-60' : 'hover:bg-surface-muted',
                  )}
                >
                  <MemberAvatar name={u.discordName} size="sm" />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-ink">{u.discordName}</span>{' '}
                    <span className="text-ink-muted">@{u.username}</span>
                  </span>
                  {note && <span className="shrink-0 text-[11px] text-ink-muted">{note}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The private message the player gets on Confirm: the server's text (the same the bot sends). */
export function DmPreview({ text }: { text: string }) {
  return (
    <div className="rounded-xl bg-surface-muted p-3.5">
      <div className="flex items-center gap-2.5">
        <Logo variant="mark" size={22} />
        <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
          {brand()} bot{' '}
          <span className="rounded bg-primary px-1 text-[10px] font-semibold uppercase leading-4 text-white">
            App
          </span>
        </p>
      </div>
      <p className="mt-2.5 whitespace-pre-line rounded-lg border-l-4 border-accent bg-surface p-3 text-[13px] leading-relaxed text-ink">
        {text}
      </p>
    </div>
  );
}
