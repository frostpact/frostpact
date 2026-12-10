import { describe, expect, it } from 'vitest';
import { pageMeta, withReturnTo } from '@shared/platform';

/** A stand-in of `document` whose head answers `head` for each selector, and whose body has a sign-in meta. */
function page(head: Record<string, string>) {
  const element = (content: string) => ({ getAttribute: () => content });
  return {
    querySelector: (selector: string) =>
      selector === 'meta[name="sign-in"]' ? element('https://evil.example.org/in') : null,
    head: {
      querySelector: (selector: string) => {
        const name = /^meta\[name="([^"]+)"\]$/.exec(selector)?.[1];
        return name !== undefined && Object.hasOwn(head, name) ? element(head[name]!) : null;
      },
    },
  };
}

describe('platform', () => {
  it('has no meta without a document', () => {
    expect(pageMeta('sign-in')).toBeNull();
  });

  it('reads the content of a meta of the head of the page', () => {
    const doc = page({ 'sign-in': 'https://example.org/in' });
    expect(pageMeta('sign-in', doc)).toBe('https://example.org/in');
    expect(pageMeta('sign-out', doc)).toBeNull();
  });

  it('reads only the head: a meta elsewhere in the page does not count', () => {
    expect(pageMeta('sign-in', page({}))).toBeNull();
    expect(pageMeta('sign-in', { ...page({}), head: null })).toBeNull();
  });

  it('treats an empty meta as absent', () => {
    expect(pageMeta('sign-in', page({ 'sign-in': '' }))).toBeNull();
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
