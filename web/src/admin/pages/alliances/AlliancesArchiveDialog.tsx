import { useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { Alliance } from '@api/admin';
import { actionFeedback, useArchiveAlliance } from '@admin/api/mutations';
import { errorText } from '@admin/layout/PageState';
import { Button, Input, Modal } from '@shared/ui';

/**
 * Archive, as /alliance archive on Discord: the tag typed to confirm (upper and lower case do not count), so two
 * clicks never archive an alliance, the main one included. The dialog stays open until the bot answers, and shows a
 * refusal or an error above the buttons.
 */
export function AlliancesArchiveDialog({
  alliance,
  members,
  onClose,
}: {
  alliance: Alliance | null;
  members: number;
  onClose: () => void;
}) {
  const archive = useArchiveAlliance();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const tag = alliance?.tag ?? '';
  const confirmed = alliance !== null && typed.trim().toUpperCase() === tag.toUpperCase();

  // The field is disabled while the answer is on its way, so the focus leaves it: a refusal gives it back.
  useEffect(() => {
    if (error && !archive.isPending) field.current?.focus();
  }, [error, archive.isPending]);

  const close = () => {
    // The request is on its way: the answer closes the dialog or shows here.
    if (archive.isPending) return;
    setTyped('');
    setError(null);
    onClose();
  };
  const submit = () => {
    if (!alliance || !confirmed || archive.isPending) return;
    setError(null);
    archive.mutate(
      { id: alliance.id },
      {
        onSuccess: (res) => {
          actionFeedback('Alliance archived', `[${alliance.tag}] is now read-only.`, res);
          setTyped('');
          onClose();
        },
        onError: (err) => setError(errorText(err)),
      },
    );
  };

  return (
    <Modal
      open={alliance !== null}
      onClose={close}
      title={alliance ? `Archive [${alliance.tag}]?` : 'Archive alliance?'}
      size="sm"
      closeDisabled={archive.isPending}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={close} disabled={archive.isPending}>
            Cancel
          </button>
          <Button
            type="submit"
            form="archive-alliance-form"
            variant="danger"
            disabled={!confirmed}
            loading={archive.isPending}
          >
            Archive
          </Button>
        </>
      }
    >
      <form
        id="archive-alliance-form"
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex items-start gap-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-danger/10 text-danger">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <p className="pt-1.5 text-sm leading-relaxed text-ink-muted">
            {alliance
              ? `The ${alliance.name} category becomes read-only on Discord, and its ${members} members become Not a member at the next role check. No messages are deleted.`
              : ''}
          </p>
        </div>
        <Input
          ref={field}
          label={`Type ${tag} to confirm.`}
          value={typed}
          placeholder={tag}
          autoFocus
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          className="[&_input]:font-mono"
          disabled={archive.isPending}
          onChange={(e) => {
            setTyped(e.target.value);
            if (error) setError(null);
          }}
        />
        {error && (
          <p
            role="alert"
            className="whitespace-pre-line rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-danger"
          >
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
