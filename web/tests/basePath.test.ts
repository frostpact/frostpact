import { describe, expect, it } from 'vitest';
import { currentBase, underBase, withoutBase } from '@shared/basePath';

describe('basePath', () => {
  it('is the root without a document', () => {
    expect(currentBase()).toBe('/');
  });

  it('puts a path of the server under the base', () => {
    expect(underBase('/api/admin/me', '/')).toBe('/api/admin/me');
    expect(underBase('/api/admin/me', '/s/abc/')).toBe('/s/abc/api/admin/me');
    expect(underBase('/auth/discord/login?returnTo=%2Fadmin', '/s/abc/')).toBe(
      '/s/abc/auth/discord/login?returnTo=%2Fadmin',
    );
    expect(underBase('/x')).toBe('/x');
  });

  it('takes the base off a path of the browser', () => {
    expect(withoutBase('/s/abc/admin/members', '/s/abc/')).toBe('/admin/members');
    expect(withoutBase('/admin/members', '/')).toBe('/admin/members');
    expect(withoutBase('/other', '/s/abc/')).toBe('/other');
  });
});
