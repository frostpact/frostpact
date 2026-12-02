import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { SilenceMinutes } from '@api/portal';
import { silencePerson } from '@portal/api/chat';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { BottomSheet } from './MessageMenu';

const DURATIONS = [10, 60, 1440, 10080] as const satisfies readonly SilenceMinutes[];
const LABEL = {
  10: 'silence.10',
  60: 'silence.60',
  1440: 'silence.1440',
  10080: 'silence.10080',
} as const;

/** Silence a member who has no Discord: how long and why. A 403 says "You can't do this here." */
export default function SilenceSheet({
  person,
  onClose,
}: {
  person: { id: string; name: string };
  onClose: () => void;
}) {
  const t = useT();
  const [minutes, setMinutes] = useState<SilenceMinutes>(60);
  const [reason, setReason] = useState('');
  const silence = useMutation({
    mutationFn: () => silencePerson(person.id, minutes, reason.trim()),
  });
  const done = silence.data;
  return (
    <BottomSheet title={t('silence.title', { name: person.name })} onClose={onClose}>
      <div className="space-y-4 p-3">
        <h2 className="font-display text-lg font-bold text-primary dark:text-white">
          {t('silence.title', { name: person.name })}
        </h2>
        {done ? (
          <>
            <p role="status" className="text-sm text-ink">
              {t('silence.done', { name: person.name, time: done.until ?? '' })}
            </p>
            <button type="button" className="btn-primary w-full" onClick={onClose}>
              {t('image.close')}
            </button>
          </>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!silence.isPending && reason.trim() !== '') silence.mutate();
            }}
          >
            <fieldset>
              <legend className="mb-1 text-sm font-medium text-ink">{t('silence.duration')}</legend>
              <div className="grid grid-cols-2 gap-2">
                {DURATIONS.map((m) => (
                  <label
                    key={m}
                    className={`flex min-h-11 cursor-pointer items-center justify-center rounded-lg border px-2 text-sm ${
                      minutes === m ? 'border-primary bg-primary-50 text-primary' : 'border-line text-ink'
                    }`}
                  >
                    <input
                      type="radio"
                      name="silence-minutes"
                      className="sr-only"
                      checked={minutes === m}
                      onChange={() => setMinutes(m)}
                    />
                    {t(LABEL[m])}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="block text-sm font-medium text-ink">
              {t('silence.reason')}
              <input
                type="text"
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-base"
              />
            </label>
            {silence.isError && <Alert text={portalErrorText(silence.error, t)} />}
            <div className="flex gap-2">
              <button type="button" className="btn-outline flex-1" onClick={onClose}>
                {t('chat.cancel')}
              </button>
              <button
                type="submit"
                className="btn-danger flex-1"
                disabled={silence.isPending || reason.trim() === ''}
              >
                {t('silence.confirm')}
              </button>
            </div>
          </form>
        )}
      </div>
    </BottomSheet>
  );
}
