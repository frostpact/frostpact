// Fails when a production dependency of the bot or of web/, direct or not, has a licence that a work under
// AGPL-3.0-only cannot include. It reads `pnpm licenses list --prod --json` in both packages, so it runs
// after `pnpm install` and `pnpm --dir web install`.
//   node scripts/check-licenses.ts
import { execFileSync } from 'node:child_process';

/**
 * The licences a work under AGPL-3.0-only can include: the permissive ones, MPL-2.0 (its section 3.3), OFL-1.1 for the
 * fonts, and the GNU licences that can be combined with it (LGPL, GPL-2.0-or-later, GPL-3.0, AGPL-3.0).
 */
export const ALLOWED_LICENSES: ReadonlySet<string> = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'Unlicense',
  'Zlib',
  'MPL-2.0',
  'OFL-1.1',
  'LGPL-2.1-only',
  'LGPL-2.1-or-later',
  'LGPL-3.0-only',
  'LGPL-3.0-or-later',
  'GPL-2.0-or-later',
  'GPL-3.0-only',
  'GPL-3.0-or-later',
  'AGPL-3.0-only',
  'AGPL-3.0-or-later',
]);

/**
 * Whether an SPDX expression is allowed: one allowed side of an OR is enough, every side of an AND must be allowed.
 * An exception (WITH), an unknown name or text that is not an expression is not allowed: a person checks it.
 */
export function isAllowed(expression: string): boolean {
  const tokens = expression
    .replace(/[()]/g, (p) => ` ${p} `)
    .trim()
    .split(/\s+/);
  let at = 0;
  const is = (word: string) => tokens[at]?.toUpperCase() === word;
  const either = (): boolean => {
    let ok = both();
    while (is('OR')) {
      at++;
      ok = both() || ok;
    }
    return ok;
  };
  const both = (): boolean => {
    let ok = one();
    while (is('AND')) {
      at++;
      ok = one() && ok;
    }
    return ok;
  };
  const one = (): boolean => {
    const token = tokens[at++];
    if (token === '(') {
      const ok = either();
      if (tokens[at++] !== ')') throw new Error('unbalanced');
      return ok;
    }
    if (token === undefined || token === ')' || ['OR', 'AND', 'WITH'].includes(token.toUpperCase())) {
      throw new Error('not an expression');
    }
    if (is('WITH')) {
      at += 2;
      return false;
    }
    return ALLOWED_LICENSES.has(token);
  };
  try {
    const ok = either();
    return ok && at === tokens.length;
  } catch {
    return false;
  }
}

/** One package of `pnpm licenses list --json`, grouped there by licence. */
export interface LicensedPackage {
  name: string;
  versions: string[];
}

/** The packages whose licence is not allowed, as "name@versions (licence)", sorted. */
export function violations(report: Record<string, LicensedPackage[]>): string[] {
  const out: string[] = [];
  for (const [license, packages] of Object.entries(report)) {
    if (isAllowed(license)) continue;
    for (const p of packages) out.push(`${p.name}@${p.versions.join(', ')} (${license})`);
  }
  return out.sort();
}

/** The licence report of the package in `dir`. */
function report(dir: string): Record<string, LicensedPackage[]> {
  const json = execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return JSON.parse(json) as Record<string, LicensedPackage[]>;
}

export function main(
  read: (dir: string) => Record<string, LicensedPackage[]> = report,
  out: Pick<NodeJS.WriteStream, 'write'> = process.stdout,
  err: Pick<NodeJS.WriteStream, 'write'> = process.stderr,
): number {
  let bad = 0;
  for (const dir of ['.', 'web']) {
    for (const v of violations(read(dir))) {
      err.write(`${dir}: ${v}\n`);
      bad++;
    }
  }
  if (bad > 0) {
    err.write(`check-licenses: ${bad} package(s) with a licence AGPL-3.0-only cannot include\n`);
    return 1;
  }
  out.write('check-licenses: every production dependency has an allowed licence\n');
  return 0;
}

if (import.meta.main) process.exitCode = main();
