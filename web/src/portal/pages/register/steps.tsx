import type { ReactNode } from 'react';
import { useT, type Translate } from '@portal/i18n';
import { furnaceLabel } from '@portal/lib/format';
import Button from '@shared/ui/Button';
import Input from '@shared/ui/Input';
import type { RegisterError, RegisterState } from './model';

type Of<S extends RegisterState['step']> = Extract<RegisterState, { step: S }>;

export function errorText(error: RegisterError | null, t: Translate): string | undefined {
  if (error === null) return undefined;
  return 'key' in error ? t(error.key) : error.text;
}

function Alert({ error }: { error: RegisterError | null }) {
  const t = useT();
  const text = errorText(error, t);
  return text ? (
    <p role="alert" className="mt-4 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
      {text}
    </p>
  ) : null;
}

/** Step 1: the alliance (nothing to choose with a single one) and the Player ID. */
export function FormStep({
  state,
  alliances,
  loading,
  onAlliance,
  onFid,
  onSubmit,
}: {
  state: Of<'form'> | Of<'lookup'>;
  alliances: { id: string; tag: string; name: string }[];
  loading: boolean;
  onAlliance: (id: string) => void;
  onFid: (fid: string) => void;
  onSubmit: () => void;
}) {
  const t = useT();
  const error = state.step === 'form' ? state.error : null;
  const only = alliances.length === 1 ? alliances[0]! : null;
  return (
    <form
      className="mt-5 space-y-4 text-left"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {only ? (
        <p className="text-sm text-ink-muted">
          {t('register.alliance')}: <strong className="text-ink">{only.tag}</strong> {only.name}
        </p>
      ) : (
        <div>
          <label htmlFor="alliance" className="label">
            {t('register.alliance')}
          </label>
          <select
            id="alliance"
            className="input"
            value={state.allianceId}
            onChange={(e) => onAlliance(e.target.value)}
          >
            <option value="" disabled />
            {alliances.map((a) => (
              <option key={a.id} value={a.id}>
                {a.tag} {a.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <Input
        label={t('register.playerId')}
        hint={t('register.playerIdHint')}
        error={
          error && 'key' in error && error.key === 'register.invalidFid' ? errorText(error, t) : undefined
        }
        inputMode="numeric"
        autoComplete="off"
        maxLength={12}
        value={state.fid}
        onChange={(e) => onFid(e.target.value)}
      />
      {error && !('key' in error && error.key === 'register.invalidFid') && <Alert error={error} />}
      <Button type="submit" className="w-full" loading={loading}>
        {t('common.continue')}
      </Button>
    </form>
  );
}

function Line({ children }: { children: ReactNode }) {
  return <p className="text-sm text-ink-muted">{children}</p>;
}

/** Step 2a: what Whiteout Stats says about the Player ID, to confirm. */
export function ConfirmStep({
  state,
  sending,
  onYes,
  onNo,
  onBack,
}: {
  state: Of<'confirm'>;
  sending: boolean;
  onYes: () => void;
  onNo: () => void;
  onBack: () => void;
}) {
  const t = useT();
  const { player } = state;
  const furnace = furnaceLabel(player.furnaceLevel);
  return (
    <div className="mt-5 text-left">
      <h2 className="font-display text-lg font-bold text-primary dark:text-white">
        {t('register.isThisYou')}
      </h2>
      <div className="mt-3 rounded-lg bg-surface-muted p-4">
        <p className="text-base font-semibold text-ink">{player.nickname}</p>
        {furnace && <Line>{furnace}</Line>}
        {player.state !== null && <Line>{t('register.state', { state: player.state })}</Line>}
        {player.allianceTag !== null && (
          <Line>{t('register.inGame', { tag: player.allianceTag, rank: player.allianceRank ?? '-' })}</Line>
        )}
      </div>
      <Alert error={state.error} />
      <div className="mt-4 flex gap-3">
        <Button variant="outline" className="flex-1" disabled={sending} onClick={onNo}>
          {t('register.no')}
        </Button>
        <Button className="flex-1" loading={sending} onClick={onYes}>
          {t('register.yes')}
        </Button>
      </div>
      <Button variant="ghost" className="mt-2 w-full" disabled={sending} onClick={onBack}>
        {t('common.back')}
      </Button>
    </div>
  );
}

/** Step 2b: the data typed by hand (nothing found, no lookup, or "No"). */
export function ManualStep({
  state,
  sending,
  onNickname,
  onFurnace,
  onSend,
  onBack,
}: {
  state: Of<'manual'>;
  sending: boolean;
  onNickname: (v: string) => void;
  onFurnace: (v: string) => void;
  onSend: () => void;
  onBack: () => void;
}) {
  const t = useT();
  return (
    <form
      className="mt-5 space-y-4 text-left"
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
    >
      <h2 className="font-display text-lg font-bold text-primary dark:text-white">
        {t('register.manualTitle')}
      </h2>
      {state.reason === 'not_found' && <Line>{t('register.notFound')}</Line>}
      {state.reason === 'unavailable' && <Line>{t('register.unavailable')}</Line>}
      <Input
        label={t('register.nickname')}
        maxLength={32}
        autoComplete="off"
        value={state.nickname}
        onChange={(e) => onNickname(e.target.value)}
      />
      <Input
        label={t('register.furnace')}
        maxLength={16}
        autoComplete="off"
        value={state.furnace}
        onChange={(e) => onFurnace(e.target.value)}
      />
      <Alert error={state.error} />
      <Button type="submit" className="w-full" loading={sending}>
        {t('register.send')}
      </Button>
      <Button variant="ghost" className="w-full" disabled={sending} onClick={onBack}>
        {t('common.back')}
      </Button>
    </form>
  );
}
