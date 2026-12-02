import { describe, expect, it } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import {
  normalizeTextChannelName,
  normalizeVoiceChannelName,
} from '../../../src/modules/structure/channelRules.ts';

describe('channel names', () => {
  it('normalises text channel names the way Discord does', () => {
    expect(normalizeTextChannelName('  War Plans 2 ')).toBe('war-plans-2');
    expect(normalizeTextChannelName('SvS -- Day!!')).toBe('svs-day');
  });
  it('keeps voice channel names readable', () => {
    expect(normalizeVoiceChannelName('  Rally   Room ')).toBe('Rally Room');
  });
  it('rejects names with nothing left', () => {
    expect(() => normalizeTextChannelName('!!!')).toThrow(UserFacingError);
    expect(() => normalizeVoiceChannelName('   ')).toThrow(UserFacingError);
  });
});
