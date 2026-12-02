import type { PortalChoice, RegisterPreview } from '@api/portal';
import type { MessageKey } from '../../i18n';

/** The text of a failure: a key of the catalog, or the text of a service error already written for the person. */
export type RegisterError = { key: MessageKey } | { text: string };
type Player = Extract<RegisterPreview, { kind: 'found' }>['player'];
type ManualReason = 'not_found' | 'unavailable' | null;

interface Base {
  allianceId: string;
  fid: string;
}
export type ConfirmState = Base & { step: 'confirm'; player: Player; error: RegisterError | null };
export type ManualState = Base & {
  step: 'manual';
  reason: ManualReason;
  nickname: string;
  furnace: string;
  error: RegisterError | null;
};
export type RegisterState =
  | (Base & { step: 'form'; error: RegisterError | null })
  | (Base & { step: 'lookup' })
  | ConfirmState
  | ManualState
  | (Base & { step: 'sending'; from: ConfirmState | ManualState })
  | { step: 'done'; allianceTag: string };

export type RegisterAction =
  | { type: 'setAlliance'; allianceId: string }
  | { type: 'setFid'; fid: string }
  | { type: 'setNickname'; nickname: string }
  | { type: 'setFurnace'; furnace: string }
  | { type: 'lookup' }
  | { type: 'lookupDone'; preview: RegisterPreview }
  | { type: 'no' }
  | { type: 'back' }
  | { type: 'send' }
  | { type: 'sent'; allianceTag: string }
  | { type: 'failed'; error: RegisterError; key?: string };

const FID = /^\d{6,12}$/;

export const isValidFid = (fid: string): boolean => FID.test(fid);

/** The state at the start; with a single alliance there is nothing to choose. */
export function initialState(alliances: readonly { id: string | number }[]): RegisterState {
  const only = alliances.length === 1 ? String(alliances[0]!.id) : '';
  return { step: 'form', allianceId: only, fid: '', error: null };
}

/** What `send` posts for the current step, or null while the step is not ready (a nickname of 1–32 characters). */
export function choiceOf(state: RegisterState): PortalChoice | null {
  if (state.step === 'confirm') return { kind: 'found' };
  if (state.step === 'manual') {
    const nickname = state.nickname.trim();
    if (nickname.length < 1 || nickname.length > 32) return null;
    return { kind: 'manual', nickname, furnace: state.furnace.trim() };
  }
  return null;
}

/** The steps of the registration as a pure machine (the page only shows the state and calls the API). */
export function reduce(state: RegisterState, action: RegisterAction): RegisterState {
  switch (action.type) {
    case 'setAlliance':
      return state.step === 'form' ? { ...state, allianceId: action.allianceId, error: null } : state;
    case 'setFid':
      return state.step === 'form'
        ? { ...state, fid: action.fid.replaceAll(/\D/g, '').slice(0, 12), error: null }
        : state;
    case 'setNickname':
      return state.step === 'manual' ? { ...state, nickname: action.nickname, error: null } : state;
    case 'setFurnace':
      return state.step === 'manual' ? { ...state, furnace: action.furnace, error: null } : state;
    case 'lookup': {
      if (state.step !== 'form') return state;
      if (!isValidFid(state.fid)) return { ...state, error: { key: 'register.invalidFid' } };
      if (state.allianceId === '') return { ...state, error: { key: 'register.allianceUnavailable' } };
      return { step: 'lookup', allianceId: state.allianceId, fid: state.fid };
    }
    case 'lookupDone': {
      if (state.step !== 'lookup') return state;
      const base = { allianceId: state.allianceId, fid: state.fid };
      if (action.preview.kind === 'found') {
        return { ...base, step: 'confirm', player: action.preview.player, error: null };
      }
      return {
        ...base,
        step: 'manual',
        reason: action.preview.reason,
        nickname: '',
        furnace: '',
        error: null,
      };
    }
    case 'no':
      return state.step === 'confirm'
        ? {
            step: 'manual',
            allianceId: state.allianceId,
            fid: state.fid,
            reason: null,
            nickname: '',
            furnace: '',
            error: null,
          }
        : state;
    case 'back':
      // Back to the Player ID, to correct it.
      return state.step === 'confirm' || state.step === 'manual'
        ? { step: 'form', allianceId: state.allianceId, fid: state.fid, error: null }
        : state;
    case 'send': {
      if (state.step !== 'confirm' && state.step !== 'manual') return state;
      if (choiceOf(state) === null) return { ...state, error: { key: 'register.invalidNickname' } };
      return { step: 'sending', allianceId: state.allianceId, fid: state.fid, from: state };
    }
    case 'sent':
      return state.step === 'sending' ? { step: 'done', allianceTag: action.allianceTag } : state;
    case 'failed': {
      if (state.step === 'lookup') {
        return { step: 'form', allianceId: state.allianceId, fid: state.fid, error: action.error };
      }
      if (state.step === 'sending') {
        // The lookup of the server is no longer valid: only a new lookup helps.
        if (action.key === 'register.lookupExpired') {
          return { step: 'form', allianceId: state.allianceId, fid: state.fid, error: action.error };
        }
        return { ...state.from, error: action.error };
      }
      return state;
    }
  }
}
