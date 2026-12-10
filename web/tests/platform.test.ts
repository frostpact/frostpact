import { describe, expect, it } from 'vitest';
import { pageMeta, withReturnTo } from '@shared/platform';

describe('platform', () => {
  it('has no meta without a document', () => {
    expect(pageMeta('sign-in')).toBeNull();
  });

  it('reads the content of a meta of the page', () => {
    const doc = {
      querySelector: (selector: string) =>
        selector === 'meta[name="sign-in"]' ? { getAttribute: () => 'https://example.org/in' } : null,
    };
    expect(pageMeta('sign-in', doc)).toBe('https://example.org/in');
    expect(pageMeta('sign-out', doc)).toBeNull();
  });

  it('treats an empty meta as absent', () => {
    const doc = { querySelector: () => ({ getAttribute: () => '' }) };
    expect(pageMeta('sign-in', doc)).toBeNull();
  });

  it('adds returnTo with ? or & as the address needs', () => {
    expect(withReturnTo('https://example.org/in', '/admin/members')).toBe(
      'https://example.org/in?returnTo=%2Fadmin%2Fmembers',
    );
    expect(withReturnTo('https://example.org/in?to=https%3A%2F%2Fexample.org%2Fs%2Fa', '/admin/x?a=1')).toBe(
      'https://example.org/in?to=https%3A%2F%2Fexample.org%2Fs%2Fa&returnTo=%2Fadmin%2Fx%3Fa%3D1',
    );
  });
});
