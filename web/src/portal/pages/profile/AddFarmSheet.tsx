import { useState } from 'react';
import { useAddFarm, useAddFarmManual } from '@portal/api/mutations';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { isValidState } from '@portal/lib/present';
import Button from '@shared/ui/Button';
import Input from '@shared/ui/Input';
import Modal from '@shared/ui/Modal';

type Step = { kind: 'fid' } | { kind: 'manual'; fid: string; reason: 'not_found' | 'unavailable' };

/**
 * Add a farm (the accounts route): the Player ID first; when Whiteout Stats does not know it the same sheet asks for the
 * nickname and the state by hand. A success closes the sheet (the list reads again by itself).
 */
export default function AddFarmSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const [step, setStep] = useState<Step>({ kind: 'fid' });
  const [fid, setFid] = useState('');
  const [nickname, setNickname] = useState('');
  const [state, setState] = useState('');
  const add = useAddFarm();
  const manual = useAddFarmManual();
  const pending = add.isPending || manual.isPending;
  const error = step.kind === 'fid' ? add.error : manual.error;
  const nick = nickname.trim();
  const fidOk = /^\d{6,12}$/.test(fid);
  const manualOk = nick.length >= 1 && nick.length <= 32 && isValidState(state);

  function submit() {
    if (pending) return;
    if (step.kind === 'fid') {
      if (!fidOk) return;
      add.mutate(fid, {
        onSuccess: (r) =>
          r.kind === 'added' ? onClose() : setStep({ kind: 'manual', fid: r.fid, reason: r.reason }),
      });
    } else if (manualOk) {
      manual.mutate({ fid: step.fid, nickname: nick, state }, { onSuccess: onClose });
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!pending) onClose();
      }}
      closeDisabled={pending}
      title={t('profile.addTitle')}
      size="sm"
      footer={
        <>
          {step.kind === 'manual' && (
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => {
                // Back to the Player ID, to correct it.
                manual.reset();
                setStep({ kind: 'fid' });
              }}
            >
              {t('common.back')}
            </Button>
          )}
          <Button variant="outline" disabled={pending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button loading={pending} disabled={step.kind === 'fid' ? !fidOk : !manualOk} onClick={submit}>
            {step.kind === 'fid' ? t('common.continue') : t('profile.add')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {step.kind === 'fid' ? (
          <Input
            label={t('register.playerId')}
            hint={t('register.playerIdHint')}
            inputMode="numeric"
            autoComplete="off"
            value={fid}
            onChange={(e) => setFid(e.target.value.trim())}
          />
        ) : (
          <>
            <p className="text-sm text-ink-muted">
              {step.reason === 'not_found' ? t('register.notFound') : t('register.unavailable')}
            </p>
            <Input
              label={t('register.nickname')}
              autoComplete="off"
              maxLength={32}
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
            />
            <Input
              label={t('profile.stateLabel')}
              inputMode="numeric"
              autoComplete="off"
              maxLength={5}
              value={state}
              onChange={(e) => setState(e.target.value.trim())}
            />
          </>
        )}
        {/* The form submits with Enter on a phone keyboard; the footer button does the same. */}
        <button type="submit" hidden />
        <Alert text={error ? portalErrorText(error, t) : undefined} />
      </form>
    </Modal>
  );
}
