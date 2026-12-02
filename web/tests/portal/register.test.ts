import { describe, expect, it } from 'vitest';
import {
  choiceOf,
  initialState,
  isValidFid,
  reduce,
  type RegisterAction,
  type RegisterState,
} from '@portal/pages/register/model';
import { furnaceLabel } from '@portal/lib/format';

const player = {
  fid: '123456789',
  nickname: 'Frost',
  furnaceLevel: 80,
  state: 5678 as number | null,
  allianceTag: 'ELM' as string | null,
  allianceRank: 'R3' as string | null,
};

const run = (state: RegisterState, ...actions: RegisterAction[]) => actions.reduce(reduce, state);
const filled = () =>
  run(
    initialState([{ id: '1' }, { id: '2' }]),
    { type: 'setAlliance', allianceId: '2' },
    { type: 'setFid', fid: '123456789' },
  );

describe('Player ID', () => {
  it.each(['123456', '123456789012'])('accepts %s', (fid) => expect(isValidFid(fid)).toBe(true));
  it.each(['', '12345', '1234567890123', '12a456', ' 123456'])('refuses %j', (fid) =>
    expect(isValidFid(fid)).toBe(false),
  );
});

describe('the registration machine', () => {
  it('starts with the only alliance already chosen, with several none', () => {
    expect(initialState([{ id: '7' }])).toMatchObject({ step: 'form', allianceId: '7' });
    expect(initialState([{ id: '7' }, { id: '8' }])).toMatchObject({ allianceId: '' });
  });

  it('keeps only digits of the Player ID', () => {
    expect(run(initialState([]), { type: 'setFid', fid: '12 34-56a' })).toMatchObject({ fid: '123456' });
  });

  it('refuses a short Player ID and an unchosen alliance without leaving the form', () => {
    const short = run(initialState([{ id: '1' }]), { type: 'setFid', fid: '123' }, { type: 'lookup' });
    expect(short).toMatchObject({ step: 'form', error: { key: 'register.invalidFid' } });
    const noAlliance = run(
      initialState([{ id: '1' }, { id: '2' }]),
      { type: 'setFid', fid: '123456' },
      { type: 'lookup' },
    );
    expect(noAlliance).toMatchObject({ step: 'form', error: { key: 'register.allianceUnavailable' } });
  });

  it('form -> lookup -> confirm -> sending -> done', () => {
    const s = run(filled(), { type: 'lookup' }, { type: 'lookupDone', preview: { kind: 'found', player } });
    expect(s).toMatchObject({ step: 'confirm', allianceId: '2', fid: '123456789' });
    expect(choiceOf(s)).toEqual({ kind: 'found' });
    const sending = reduce(s, { type: 'send' });
    expect(sending.step).toBe('sending');
    expect(reduce(sending, { type: 'sent', allianceTag: 'ELM' })).toEqual({
      step: 'done',
      allianceTag: 'ELM',
    });
  });

  it('a lookup that finds nothing goes to the manual step with the reason', () => {
    const s = run(
      filled(),
      { type: 'lookup' },
      { type: 'lookupDone', preview: { kind: 'manual', reason: 'unavailable' } },
    );
    expect(s).toMatchObject({ step: 'manual', reason: 'unavailable', nickname: '', furnace: '' });
  });

  it('"No" goes to the manual step with empty fields and no reason', () => {
    const s = run(
      filled(),
      { type: 'lookup' },
      { type: 'lookupDone', preview: { kind: 'found', player } },
      { type: 'no' },
    );
    expect(s).toMatchObject({ step: 'manual', reason: null, nickname: '', furnace: '' });
  });

  it('manual needs a nickname of 1-32 characters; the furnace is optional', () => {
    const manual = run(
      filled(),
      { type: 'lookup' },
      { type: 'lookupDone', preview: { kind: 'manual', reason: 'not_found' } },
    );
    expect(reduce(manual, { type: 'send' })).toMatchObject({
      step: 'manual',
      error: { key: 'register.invalidNickname' },
    });
    const long = reduce(manual, { type: 'setNickname', nickname: 'x'.repeat(33) });
    expect(reduce(long, { type: 'send' }).step).toBe('manual');
    const ok = reduce(manual, { type: 'setNickname', nickname: '  Frost ' });
    expect(choiceOf(ok)).toEqual({ kind: 'manual', nickname: 'Frost', furnace: '' });
    const withFurnace = reduce(ok, { type: 'setFurnace', furnace: ' FC5 ' });
    expect(choiceOf(withFurnace)).toEqual({ kind: 'manual', nickname: 'Frost', furnace: 'FC5' });
    expect(reduce(withFurnace, { type: 'send' }).step).toBe('sending');
  });

  it('an error of the lookup goes back to the form with its text', () => {
    const s = run(filled(), { type: 'lookup' }, { type: 'failed', error: { text: 'taken' } });
    expect(s).toMatchObject({ step: 'form', fid: '123456789', error: { text: 'taken' } });
  });

  it('an error of the send goes back to the step it came from, keeping what was typed', () => {
    const manual = run(
      filled(),
      { type: 'lookup' },
      { type: 'lookupDone', preview: { kind: 'manual', reason: 'not_found' } },
      { type: 'setNickname', nickname: 'Frost' },
      { type: 'send' },
      { type: 'failed', error: { text: 'nope' } },
    );
    expect(manual).toMatchObject({ step: 'manual', nickname: 'Frost', error: { text: 'nope' } });
    const found = run(
      filled(),
      { type: 'lookup' },
      { type: 'lookupDone', preview: { kind: 'found', player } },
      { type: 'send' },
      { type: 'failed', error: { text: 'nope' } },
    );
    expect(found).toMatchObject({ step: 'confirm', error: { text: 'nope' } });
  });

  it('an expired lookup sends the person back to the form', () => {
    const s = run(
      filled(),
      { type: 'lookup' },
      { type: 'lookupDone', preview: { kind: 'found', player } },
      { type: 'send' },
      { type: 'failed', error: { text: 'expired' }, key: 'register.lookupExpired' },
    );
    expect(s).toMatchObject({ step: 'form', fid: '123456789' });
  });

  it('ignores actions of another step', () => {
    const form = filled();
    expect(reduce(form, { type: 'send' })).toBe(form);
    expect(reduce(form, { type: 'no' })).toBe(form);
    expect(reduce(form, { type: 'sent', allianceTag: 'ELM' })).toBe(form);
  });

  it('Back from the confirmation and from the manual step goes to the form with the Player ID', () => {
    const atForm = { step: 'form', allianceId: '2', fid: '123456789', error: null };
    const found = run(
      filled(),
      { type: 'lookup' },
      { type: 'lookupDone', preview: { kind: 'found', player } },
    );
    expect(run(found, { type: 'back' })).toEqual(atForm);
    const typed = run(
      filled(),
      { type: 'lookup' },
      { type: 'lookupDone', preview: { kind: 'manual', reason: 'not_found' } },
      { type: 'setNickname', nickname: 'Frost' },
    );
    expect(run(typed, { type: 'back' })).toEqual(atForm);
    // Not from the form, and not while the request is on its way.
    expect(run(filled(), { type: 'back' })).toEqual(filled());
    expect(run(found, { type: 'send' }, { type: 'back' })).toMatchObject({ step: 'sending' });
  });
});

describe('furnaceLabel', () => {
  it.each([
    [1, 'F1'],
    [30, 'F30'],
    [35, 'FC1'],
    [42, 'FC2'],
    [80, 'FC10'],
    [null, null],
    [0, null],
  ])('%s -> %s', (level, label) => expect(furnaceLabel(level)).toBe(label));
});
