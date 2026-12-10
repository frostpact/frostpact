/** The part of a <meta> of the entry page that a function reads: `document` has it, so do the stand-ins of the tests. */
interface MetaSource {
  querySelector(selector: string): { getAttribute(name: string): string | null } | null;
}

/**
 * The content of `<meta name="…">` of the page, or null (no meta, an empty one, or no document). The server writes
 * `sign-in` and `sign-out` only when the hosting platform signs the identities: without them nothing changes.
 */
export function pageMeta(
  name: string,
  doc: MetaSource | undefined = typeof document === 'undefined' ? undefined : document,
): string | null {
  const content = doc?.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? null;
  return content === null || content === '' ? null : content;
}

/** An address with `returnTo` added: the page to come back to once the platform has signed the person in. */
export function withReturnTo(url: string, returnTo: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}returnTo=${encodeURIComponent(returnTo)}`;
}
