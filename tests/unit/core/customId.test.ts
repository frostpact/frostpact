import { describe, expect, it } from 'vitest';
import { decodeId, encodeId } from '../../../src/core/interactions/customId.ts';

describe('customId', () => {
  it('round-trips module, action and args', () => {
    const id = encodeId('members', 'approve', ['123', 4]);
    expect(id).toBe('members:approve:v1:123:4');
    expect(decodeId(id)).toEqual({ route: 'members:approve', args: ['123', '4'] });
  });
  it('rejects parts containing a colon', () => {
    expect(() => encodeId('a', 'b', ['x:y'])).toThrow(/":"/);
  });
  it('rejects ids longer than 100 characters', () => {
    expect(() => encodeId('a', 'b', ['x'.repeat(100)])).toThrow(/too long/);
  });
  it('ignores ids with another version or shape', () => {
    expect(decodeId('a:b:v2:x')).toBeNull();
    expect(decodeId('garbage')).toBeNull();
  });
});
