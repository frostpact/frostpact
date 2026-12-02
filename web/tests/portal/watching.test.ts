import { describe, expect, it } from 'vitest';
import { leaveSays, watchValue } from '@portal/lib/watching';

describe('watchValue', () => {
  it('tells the channel while the page is on screen and nothing when it is hidden', () => {
    expect(watchValue('1', true)).toBe('1');
    expect(watchValue('1', false)).toBeNull();
  });
});

describe('leaveSays', () => {
  it('says none when the chat was left', () => {
    expect(leaveSays(null, '1', '1')).toBe(true);
  });
  it('says nothing when another channel took its place', () => {
    expect(leaveSays('2', '2', '1')).toBe(false);
  });
  it('says nothing for the same channel mounted again (StrictMode)', () => {
    expect(leaveSays('1', '1', '1')).toBe(false);
  });
  it('says nothing when the server already has none', () => {
    expect(leaveSays(null, null, '1')).toBe(false);
  });
});
