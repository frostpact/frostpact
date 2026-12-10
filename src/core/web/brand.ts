/** The five characters that can end an HTML text or an attribute value, as entities. */
const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);
}

/**
 * What the server writes in an entry page of web/: the name of the installation, the title of the page, and the path the
 * app is served under (`/`, or `/panel/` for a panel at https://example.org/panel), in <base href>: the build refers to
 * its files with relative paths, so the page finds them under any path.
 */
export interface BrandedPage {
  brand: string;
  title: string;
  base: string;
  /** Where Sign in goes when a hosting platform signs the identities (the web follows it instead of Discord). */
  signIn?: string;
  /** Where Sign out goes in the same case. */
  signOut?: string;
}

const TITLE = /<title>[^<]*<\/title>/;
const BRAND_META = /<meta name="brand" content="[^"]*"\s*\/?>/;
const BASE_TAG = /<base href="[^"]*"\s*\/?>/;

/**
 * An entry page of web/ with the name of the installation: its <title>, the <meta name="brand"> the web reads before its
 * first render, and the <base href> of the path it is served under, all escaped. The sources carry the defaults; a page
 * without the meta gets it before </head>, one without the <base> gets it right after <head>, before any relative path.
 * Functions as replacements: a "$&" in a name stays as it is.
 */
export function brandPage(html: string, page: BrandedPage): string {
  const meta = `<meta name="brand" content="${escapeHtml(page.brand)}" />`;
  const base = `<base href="${escapeHtml(page.base)}" />`;
  const titled = html.replace(TITLE, () => `<title>${escapeHtml(page.title)}</title>`);
  const based = BASE_TAG.test(titled)
    ? titled.replace(BASE_TAG, () => base)
    : titled.replace('<head>', () => `<head>\n    ${base}`);
  const branded = BRAND_META.test(based)
    ? based.replace(BRAND_META, () => meta)
    : based.replace('</head>', () => `  ${meta}\n  </head>`);
  const platform = [
    page.signIn === undefined ? '' : `  <meta name="sign-in" content="${escapeHtml(page.signIn)}" />\n`,
    page.signOut === undefined ? '' : `  <meta name="sign-out" content="${escapeHtml(page.signOut)}" />\n`,
  ].join('');
  return platform === '' ? branded : branded.replace('</head>', () => `${platform}  </head>`);
}
