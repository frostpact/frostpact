import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The aliases of tsconfig.json; @api/* are files of types only, erased by `import type`. */
export const alias = {
  '@shared': here('./src/shared'),
  '@admin': here('./src/admin'),
  '@portal': here('./src/portal'),
  '@api/core': here('../src/core/web/apiTypes.ts'),
  '@api/admin': here('../src/modules/admin/api/types.ts'),
  '@api/portal': here('../src/modules/portal/api/types.ts'),
};

// In development one origin at a time: the panel (8081) or, with VITE_PORTAL=1, the portal (8082).
const target = process.env.VITE_PORTAL ? 'http://127.0.0.1:8082' : 'http://127.0.0.1:8081';

export default defineConfig({
  // Relative paths: the server writes the path of the area in <base href> (src/core/web/brand.ts), so the same build
  // works at the root and under a path.
  base: './',
  plugins: [react()],
  resolve: { alias },
  build: {
    // One HTML per area; the manifest lets the bot find the files of each one.
    manifest: true,
    rollupOptions: { input: { admin: here('./admin.html'), portal: here('./portal.html') } },
    // Never data: URIs (small fonts would be inlined): the CSP allows fonts and images from 'self' only.
    assetsInlineLimit: 0,
    reportCompressedSize: true,
  },
  server: {
    port: 5173,
    // The bot's listener of the area; changeOrigin false keeps the browser's Origin, which the CSRF check compares.
    proxy: {
      '/api': { target, changeOrigin: false },
      '/auth': { target, changeOrigin: false },
      // The manifest of the portal is a route of the bot.
      '/portal/manifest.webmanifest': { target, changeOrigin: false },
    },
  },
});
