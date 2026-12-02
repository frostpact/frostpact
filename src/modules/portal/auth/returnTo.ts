export const DEFAULT_PORTAL_RETURN_TO = '/portal/';
// No whitespace and no control character (C0, DEL, C1) anywhere: the value ends up in a Location header.
const RETURN_TO = /^\/portal(\/[^?#\s\u0000-\u001f\u007f-\u009f]*)?(\?[^#\s\u0000-\u001f\u007f-\u009f]*)?$/;

/**
 * A deep link of the portal to go back to after the sign-in: the same rules as the panel's safeReturnTo with the
 * /portal prefix. Anything else becomes /portal/: whitespace or control characters, a backslash (a browser reads it
 * as /), a path that does not decode, and dot segments that would leave /portal, also percent-encoded.
 */
export function safePortalReturnTo(value: string | undefined | null): string {
  if (!value || value.length > 512 || value.startsWith('//') || !RETURN_TO.test(value))
    return DEFAULT_PORTAL_RETURN_TO;
  let path: string;
  try {
    path = decodeURIComponent(value.split('?')[0] ?? '');
  } catch {
    return DEFAULT_PORTAL_RETURN_TO;
  }
  if (path.includes('\\') || path.split('/').some((part) => part === '.' || part === '..'))
    return DEFAULT_PORTAL_RETURN_TO;
  return value;
}
