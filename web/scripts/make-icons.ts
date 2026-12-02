// Renders the PNG icons of the portal from the SVG logos: node web/scripts/make-icons.ts
// (from the repository root; run `pnpm --dir web exec playwright install chromium` first if needed).
// The PNGs depend on the Chromium version, so they are not reproducible byte for byte: the tests check sizes and pixels.
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const icons = [
  { source: 'logo.svg', file: 'icon-192.png', size: 192, opaque: false },
  { source: 'logo.svg', file: 'icon-512.png', size: 512, opaque: false },
  { source: 'logo-maskable.svg', file: 'icon-maskable-512.png', size: 512, opaque: true },
];

const browser = await chromium.launch();
try {
  for (const { source, file, size, opaque } of icons) {
    const svg = readFileSync(new URL(`./icons/${source}`, import.meta.url), 'utf8').replace(
      '<svg ',
      `<svg width="${size}" height="${size}" `,
    );
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
    const png = await page.screenshot({ omitBackground: !opaque });
    writeFileSync(new URL(`../public/portal/${file}`, import.meta.url), png);
    await page.close();
  }
} finally {
  await browser.close();
}
