import { beforeAll, expect } from 'vitest';
import { loadCatalog, type PortalLanguage } from '@portal/i18n';

// A record, so a new language of the API type fails the typecheck here until it is listed.
const EVERY: Record<PortalLanguage, true> = {
  en: true,
  ru: true,
  tr: true,
  'zh-CN': true,
  de: true,
  fr: true,
  es: true,
  'pt-BR': true,
  it: true,
};

/** Every language of the portal. */
export const LANGUAGES = Object.keys(EVERY) as PortalLanguage[];

/** Before the tests of a file: the catalog of every language, fetched as the portal fetches one on demand. */
export function loadEveryCatalog(): void {
  beforeAll(async () => {
    for (const language of LANGUAGES) expect(await loadCatalog(language), language).toBe(true);
  });
}
