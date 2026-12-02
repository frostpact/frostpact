import { describe, expect, it } from 'vitest';
import { wrapFocus } from '@portal/lib/focusTrap';

describe('wrapFocus', () => {
  const items = ['reply', 'translate', 'delete'];

  it('goes from the last to the first with Tab, and from the first to the last with Shift+Tab', () => {
    expect(wrapFocus(items, 'delete', false)).toBe('reply');
    expect(wrapFocus(items, 'reply', true)).toBe('delete');
  });

  it('lets the browser move between the others', () => {
    expect(wrapFocus(items, 'reply', false)).toBeNull();
    expect(wrapFocus(items, 'delete', true)).toBeNull();
  });

  it('enters from the sheet itself at the first or the last', () => {
    expect(wrapFocus(items, null, false)).toBe('reply');
    expect(wrapFocus(items, null, true)).toBe('delete');
  });

  it('has nowhere to go without controls', () => {
    expect(wrapFocus([], null, false)).toBeNull();
  });
});
