import { useReducer } from 'react';
import { useNavigate } from 'react-router-dom';
import { useRegister, useRegisterLookup } from '@portal/api/mutations';
import { useAlliances } from '@portal/api/queries';
import { useT } from '@portal/i18n';
import { PageError } from '@portal/layout/PageError';
import Splash from '@portal/layout/Splash';
import { Wordmark } from '@portal/layout/TopBar';
import { portalErrorText } from '@portal/lib/errors';
import { ApiError } from '@shared/api/client';
import { choiceOf, initialState, reduce, type RegisterAction, type RegisterState } from './register/model';
import { ConfirmStep, FormStep, ManualStep } from './register/steps';

/**
 * The registration of a person without Discord. A person who was rejected and still has a session
 * sees the same page: the server uses the identity of the session.
 */
export default function RegisterPage() {
  const alliances = useAlliances();
  const t = useT();
  if (alliances.isPending) return <Splash />;
  if (alliances.data === undefined) {
    return (
      <div className="min-h-screen grid place-items-center bg-surface-page p-6">
        <PageError error={alliances.error} retry={() => void alliances.refetch()} />
      </div>
    );
  }
  return (
    <div className="min-h-screen grid place-items-center bg-surface-page p-6">
      <div className="card w-full max-w-md p-6">
        <div className="text-center">
          <Wordmark size={30} />
          <h1 className="mt-5 font-display text-xl font-bold text-primary dark:text-white">
            {t('register.title')}
          </h1>
        </div>
        <Steps alliances={alliances.data} />
      </div>
    </div>
  );
}

function Steps({ alliances }: { alliances: { id: string; tag: string; name: string }[] }) {
  const t = useT();
  const navigate = useNavigate();
  const [state, dispatch] = useReducer(reduce, alliances, initialState);
  const lookup = useRegisterLookup();
  const register = useRegister();

  const fail = (err: unknown) =>
    dispatch({
      type: 'failed',
      error: { text: portalErrorText(err, t) },
      key: err instanceof ApiError ? err.key : undefined,
    });

  // The request is made from the handler, once: the limit is 5 an hour per address, an effect could repeat it.
  const step = (action: RegisterAction) => {
    const next = reduce(state, action);
    dispatch(action);
    if (next.step === 'lookup' && state.step !== 'lookup') {
      lookup.mutate(
        { allianceId: next.allianceId, fid: next.fid },
        { onSuccess: (preview) => dispatch({ type: 'lookupDone', preview }), onError: fail },
      );
    } else if (next.step === 'sending' && state.step !== 'sending') {
      const choice = choiceOf(next.from);
      if (choice === null) return;
      register.mutate(
        { allianceId: next.allianceId, fid: next.fid, choice },
        {
          onSuccess: ({ allianceTag }) => {
            dispatch({ type: 'sent', allianceTag });
            navigate('/', { replace: true });
          },
          onError: fail,
        },
      );
    }
  };

  const view = (s: RegisterState) => {
    switch (s.step) {
      case 'form':
      case 'lookup':
        return (
          <FormStep
            state={s}
            alliances={alliances}
            loading={s.step === 'lookup'}
            onAlliance={(allianceId) => step({ type: 'setAlliance', allianceId })}
            onFid={(fid) => step({ type: 'setFid', fid })}
            onSubmit={() => step({ type: 'lookup' })}
          />
        );
      case 'confirm':
        return (
          <ConfirmStep
            state={s}
            sending={false}
            onYes={() => step({ type: 'send' })}
            onNo={() => step({ type: 'no' })}
            onBack={() => step({ type: 'back' })}
          />
        );
      case 'manual':
        return (
          <ManualStep
            state={s}
            sending={false}
            onNickname={(nickname) => step({ type: 'setNickname', nickname })}
            onFurnace={(furnace) => step({ type: 'setFurnace', furnace })}
            onSend={() => step({ type: 'send' })}
            onBack={() => step({ type: 'back' })}
          />
        );
      case 'sending':
        return s.from.step === 'confirm' ? (
          <ConfirmStep state={s.from} sending onYes={() => {}} onNo={() => {}} onBack={() => {}} />
        ) : (
          <ManualStep
            state={s.from}
            sending
            onNickname={() => {}}
            onFurnace={() => {}}
            onSend={() => {}}
            onBack={() => {}}
          />
        );
      case 'done':
        return null;
    }
  };
  return view(state);
}
