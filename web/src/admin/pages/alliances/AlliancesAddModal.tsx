import { useState } from 'react';
import type { Alliance } from '@api/admin';
import { actionFailed, actionFeedback, useAddAlliance } from '@admin/api/mutations';
import { ApiError } from '@shared/api/client';
import { Input, Modal, Select } from '@shared/ui';

const KINDS: { value: Alliance['kind']; label: string }[] = [
  { value: 'main', label: 'Main' },
  { value: 'sister', label: 'Sister' },
  { value: 'academy', label: 'Academy' },
];

/**
 * Add alliance: the tag, the name, the type and the state, as /alliance add. The bot checks them and creates the
 * roles and channels on Discord before answering; its messages show above the buttons.
 */
export function AlliancesAddModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const add = useAddAlliance();
  const [tag, setTag] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Alliance['kind']>('sister');
  const [state, setState] = useState('');
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setTag('');
    setName('');
    setKind('sister');
    setState('');
    setError(null);
    onClose();
  };
  const submit = () => {
    // Only empty fields here: the rules of a tag, a name, a type and a state are the bot's.
    if (!tag.trim() || !name.trim() || !state.trim()) {
      setError('Fill in the tag, the name and the state.');
      return;
    }
    setError(null);
    add.mutate(
      { tag, name, kind, state: Number(state) },
      {
        onSuccess: (res) => {
          actionFeedback(
            'Alliance added',
            `[${res.alliance.tag}] ${res.alliance.name} is ready, with its roles and channels on Discord.`,
            res,
          );
          close();
        },
        onError: (err) =>
          err instanceof ApiError && err.status === 422 ? setError(err.message) : actionFailed(err),
      },
    );
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="Add alliance"
      size="md"
      footer={
        <>
          <button type="button" className="btn-outline" onClick={close}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={submit} disabled={add.isPending}>
            Add alliance
          </button>
        </>
      }
    >
      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Input
          label="Tag"
          value={tag}
          maxLength={5}
          placeholder="ABC"
          autoFocus
          autoComplete="off"
          className="font-mono"
          onChange={(e) => setTag(e.target.value.toUpperCase())}
          hint="2-5 letters or digits, uppercase."
        />
        <Input
          label="Name"
          value={name}
          maxLength={50}
          placeholder="Alpha Base"
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
        />
        <Select
          label="Type"
          value={kind}
          onChange={(e) => setKind(e.target.value as Alliance['kind'])}
          options={KINDS}
          hint="Only one main alliance is allowed."
        />
        <Input
          label="State"
          inputMode="numeric"
          value={state}
          maxLength={5}
          onChange={(e) => setState(e.target.value.replace(/\D/g, ''))}
          hint="The game state where the alliance plays."
        />
        <p className="text-[13px] text-ink-muted">
          The bot creates the category, the roles and the channels of the alliance on Discord right away.
        </p>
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
