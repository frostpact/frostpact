/** Where portal.html links its manifest: a route of the portal, before the files of the build. */
export const MANIFEST_PATH = '/portal/manifest.webmanifest';

export interface PortalManifest {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: 'standalone';
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose: 'any' | 'maskable' }[];
}

/**
 * The web manifest of the portal with the name of the installation: "{brand} Portal", and the
 * name alone under the icon of the home screen; the rest as the file of the build had it.
 */
export function portalManifest(brand: string): PortalManifest {
  return {
    name: `${brand} Portal`,
    short_name: brand,
    start_url: '/portal/',
    scope: '/portal/',
    display: 'standalone',
    background_color: '#0B2E4F',
    theme_color: '#0B2E4F',
    icons: [
      { src: '/portal/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/portal/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/portal/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
