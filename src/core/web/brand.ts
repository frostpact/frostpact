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

/** What the server writes in an entry page of web/: the name of the installation and the title of the page. */
export interface BrandedPage {
  brand: string;
  title: string;
}

const TITLE = /<title>[^<]*<\/title>/;
const BRAND_META = /<meta name="brand" content="[^"]*"\s*\/?>/;

/**
 * An entry page of web/ with the name of the installation: its <title>, and the
 * <meta name="brand"> the web reads before its first render, both escaped. The sources carry the default name; a page
 * without the meta gets it before </head>. Functions as replacements: a "$&" in a name stays as it is.
 */
export function brandPage(html: string, page: BrandedPage): string {
  const meta = `<meta name="brand" content="${escapeHtml(page.brand)}" />`;
  const titled = html.replace(TITLE, () => `<title>${escapeHtml(page.title)}</title>`);
  if (BRAND_META.test(titled)) return titled.replace(BRAND_META, () => meta);
  return titled.replace('</head>', () => `  ${meta}\n  </head>`);
}
