import { describe, expect, it } from 'vitest';
import { DEFAULT_PORTAL_RETURN_TO, safePortalReturnTo } from '../../../src/modules/portal/auth/returnTo.ts';

describe('safePortalReturnTo', () => {
  it('defaults to /portal/', () => {
    expect(DEFAULT_PORTAL_RETURN_TO).toBe('/portal/');
  });

  it.each([
    ['/portal/chat?tab=1', '/portal/chat?tab=1'],
    ['/portal', '/portal'],
    ['/portal?tab=1', '/portal?tab=1'],
    ['/portal/profile/accounts', '/portal/profile/accounts'],
    ['/portal/chat?q=John%20Doe', '/portal/chat?q=John%20Doe'],
    ['/portal/chat?q=%2e%2e', '/portal/chat?q=%2e%2e'],
    ['https://evil.example/portal', DEFAULT_PORTAL_RETURN_TO],
    ['//evil.example/portal', DEFAULT_PORTAL_RETURN_TO],
    ['//evil', DEFAULT_PORTAL_RETURN_TO],
    ['\\evil', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/../api/portal/me', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/%2e%2e/api/portal/me', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/%2E%2E/api/portal/me', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/.%2e/api', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/..%2fapi/portal/me', DEFAULT_PORTAL_RETURN_TO],
    ['/portal\\..\\api', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/%5c..%5capi', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/%zz', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/chat\r\nSet-Cookie: x=1', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/chat\nx', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/chat\t1', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/chat 1', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/chat\u0000', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/chat\u007f', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/chat\u0085', DEFAULT_PORTAL_RETURN_TO],
    ['/portal/chat#tab', DEFAULT_PORTAL_RETURN_TO],
    ['/admin/x', DEFAULT_PORTAL_RETURN_TO],
    ['/admin/overview', DEFAULT_PORTAL_RETURN_TO],
    ['/portalx', DEFAULT_PORTAL_RETURN_TO],
    ['/api/portal/me', DEFAULT_PORTAL_RETURN_TO],
    [`/portal/${'x'.repeat(520)}`, DEFAULT_PORTAL_RETURN_TO],
    ['', DEFAULT_PORTAL_RETURN_TO],
    [undefined, DEFAULT_PORTAL_RETURN_TO],
    [null, DEFAULT_PORTAL_RETURN_TO],
  ])('returnTo %j → %s', (input, output) => {
    expect(safePortalReturnTo(input)).toBe(output);
  });
});
