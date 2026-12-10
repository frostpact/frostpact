/** The part of the entry page that a function reads: `document` has it, so do the stand-ins of the tests. */
interface MetaSource {
  head: {
    querySelector(selector: string): { getAttribute(name: string): string | null } | null;
  } | null;
}

/**
 * The content of `<meta name="…">` in the head of the page, or null (no meta, an empty one, or no document). The
 * server writes `sign-in` and `sign-out` there only when the hosting platform signs the identities: without them
 * nothing changes. Only the head counts: the server writes it, while the body shows content of other people.
 */
export function pageMeta(
  name: string,
  doc: MetaSource | undefined = typeof document === 'undefined' ? undefined : document,
): string | null {
  const content = doc?.head?.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? null;
  return content === null || content === '' ? null : content;
}

/** An address with `returnTo` added: the page to come back to once the platform has signed the person in. */
export function withReturnTo(url: string, returnTo: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}returnTo=${encodeURIComponent(returnTo)}`;
}
