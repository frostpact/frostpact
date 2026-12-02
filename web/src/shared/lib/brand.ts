/** The name of an installation without BRAND_NAME, and of the pages Vite serves in development. */
export const DEFAULT_BRAND = 'Frostpact';

/** What readBrand reads: the document of the page, or a fake one in the tests. */
export interface BrandSource {
  querySelector(selector: string): { getAttribute(name: string): string | null } | null;
}

/** The name the server wrote in <meta name="brand">; the default when the page has none or an empty one. */
export function readBrand(doc: BrandSource | undefined): string {
  const value = doc?.querySelector('meta[name="brand"]')?.getAttribute('content')?.trim() ?? '';
  return value === '' ? DEFAULT_BRAND : value;
}

let current: string | null = null;

/**
 * The name of the installation, read from the page at the first call and kept. The scripts of the build are modules,
 * which run after the HTML is parsed: the meta is there before the first render.
 */
export function brand(): string {
  current ??= readBrand(typeof document === 'undefined' ? undefined : document);
  return current;
}

/** Another name: for the tests. */
export function setBrand(name: string): void {
  current = name;
}

/** The letter of the square logo of the panel: the first character of the name, in lower case. */
export function brandMark(name: string): string {
  return (Array.from(name)[0] ?? '').toLowerCase();
}

/** The round avatar of the bot in the previews of the panel: the whole name up to 3 characters, else its initial. */
export function brandAvatar(name: string): string {
  const chars = Array.from(name);
  return chars.length <= 3 ? name : (chars[0] ?? '').toUpperCase();
}
