// Weight of the portal's first page: gzip JS + CSS, over 180 KB fails. Run after `vite build`.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const LIMIT_KB = 180;
const dist = new URL('../dist/', import.meta.url);

interface Entry {
  file: string;
  src?: string;
  css?: string[];
  imports?: string[];
  dynamicImports?: string[];
}
const manifest = JSON.parse(readFileSync(new URL('.vite/manifest.json', dist), 'utf8')) as Record<
  string,
  Entry
>;

const files = new Set<string>();
const seen = new Set<string>();

/** Adds a chunk, its CSS and, recursively, its static imports (never the dynamic ones). */
function visit(key: string): void {
  if (seen.has(key)) return;
  seen.add(key);
  const entry = manifest[key];
  if (!entry) throw new Error(`manifest has no entry ${key}`);
  files.add(entry.file);
  for (const css of entry.css ?? []) files.add(css);
  for (const dep of entry.imports ?? []) visit(dep);
}

visit('portal.html');
// The page a new visitor opens first is a lazy chunk: it belongs to the first load too.
const signIn = Object.keys(manifest).find((k) => manifest[k]?.src === 'src/portal/pages/SignInPage.tsx');
if (!signIn) throw new Error('manifest has no entry for src/portal/pages/SignInPage.tsx');
visit(signIn);

let total = 0;
for (const file of [...files].sort()) {
  const size = gzipSync(readFileSync(new URL(file, dist)), { level: 9 }).length;
  total += size;
  console.log(`${(size / 1024).toFixed(1).padStart(7)} KB  ${file}`);
}
const totalKb = total / 1024;
console.log(`${totalKb.toFixed(1).padStart(7)} KB  total (limit ${LIMIT_KB} KB)`);
if (totalKb > LIMIT_KB) {
  console.error(`The first page weighs ${totalKb.toFixed(1)} KB gzip, over the ${LIMIT_KB} KB limit.`);
  process.exit(1);
}
