// Writes web/dist/THIRD-PARTY-NOTICES.txt: name, version, licence and licence text of every production package of web/
// (the libraries and the Inter and Manrope fonts that end up in the bundle). Runs after `vite build`; a package without a
// readable licence file stops the build, because a missing notice is worse than a stopped build.
//   node scripts/third-party-notices.ts
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** One package of `pnpm licenses list --json`, grouped there by licence; `paths` runs parallel to `versions`. */
export interface LicensedPackage {
  name: string;
  versions: string[];
  paths: string[];
}
export type LicenseReport = Record<string, LicensedPackage[]>;

/** A licence or notice file: LICENSE, LICENCE-MIT, LICENSE.md, COPYING, NOTICE.txt... never a source file. */
const NOTICE_FILE = /^(licen[sc]e|copying|notice)([-_.][\w.-]+)?$/i;
const SOURCE_EXTENSION = /\.(c?js|mjs|ts|tsx|json|css|d\.ts)$/i;

/** The licence and notice files of a package folder, sorted by name, with their text. */
function noticeFiles(dir: string): { file: string; text: string }[] {
  return readdirSync(dir)
    .filter((f) => NOTICE_FILE.test(f) && !SOURCE_EXTENSION.test(f) && statSync(join(dir, f)).isFile())
    .sort()
    .map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8').trim() }))
    .filter((f) => f.text !== '');
}

const RULE = '='.repeat(78);

/** The text of the notices file. Throws, naming the package, when one has no licence file. */
export function buildNotices(report: LicenseReport): string {
  const entries: { name: string; version: string; license: string; dir: string }[] = [];
  for (const [license, packages] of Object.entries(report)) {
    for (const p of packages) {
      p.versions.forEach((version, i) => {
        const dir = p.paths[i];
        if (dir === undefined) throw new Error(`third-party-notices: no folder for ${p.name}@${version}`);
        entries.push({ name: p.name, version, license, dir });
      });
    }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const out = [
    'Third-party notices',
    '',
    'The staff panel and the portal include the packages below. Each is listed with its version, its licence and the text',
    'of its licence and notice files, as published with the package.',
    '',
    `${entries.length} packages`,
  ];
  for (const e of entries) {
    const files = noticeFiles(e.dir);
    if (files.length === 0) {
      throw new Error(`third-party-notices: ${e.name}@${e.version} has no readable licence file in ${e.dir}`);
    }
    out.push('', RULE, `${e.name}@${e.version}`, `License: ${e.license}`, RULE);
    for (const f of files) out.push('', `--- ${f.file} ---`, '', f.text);
  }
  return `${out.join('\n')}\n`;
}

const webDir = fileURLToPath(new URL('..', import.meta.url));

/** The licence report of the production packages of web/. */
function report(): LicenseReport {
  const json = execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
    cwd: webDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(json) as LicenseReport;
}

if (import.meta.main) {
  const text = buildNotices(report());
  writeFileSync(join(webDir, 'dist', 'THIRD-PARTY-NOTICES.txt'), text);
  console.log(
    `third-party-notices: ${text.split('\n').filter((l) => l.includes('License: ')).length} packages`,
  );
}
