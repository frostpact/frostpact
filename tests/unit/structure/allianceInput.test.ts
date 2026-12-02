import { describe, expect, it } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { parseAllianceInput } from '../../../src/modules/structure/allianceService.ts';

describe('parseAllianceInput', () => {
  it('normalises valid input', () => {
    expect(parseAllianceInput({ tag: ' elm ', name: ' Elmwood ', kind: 'main', state: '1234' })).toEqual({
      tag: 'ELM',
      name: 'Elmwood',
      kind: 'main',
      kid: 1234,
    });
  });
  it.each([
    [{ tag: 'E', name: 'x', kind: 'main', state: 1 }, /tag/],
    [{ tag: 'TOOLONG', name: 'x', kind: 'main', state: 1 }, /tag/],
    [{ tag: 'ELM', name: '', kind: 'main', state: 1 }, /name/],
    [{ tag: 'ELM', name: 'x', kind: 'boss', state: 1 }, /type/],
    [{ tag: 'ELM', name: 'x', kind: 'main', state: '12a' }, /state/],
    [{ tag: 'ELM', name: 'x', kind: 'main', state: 0 }, /state/],
  ])('rejects %o', (raw, message) => {
    expect(() => parseAllianceInput(raw)).toThrow(UserFacingError);
    expect(() => parseAllianceInput(raw)).toThrow(message);
  });
});
