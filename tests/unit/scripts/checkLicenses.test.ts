import { describe, expect, it } from 'vitest';
import { isAllowed, main, violations, type LicensedPackage } from '../../../scripts/check-licenses.ts';

const pkg = (name: string, version = '1.0.0'): LicensedPackage => ({ name, versions: [version] });

function sink() {
  const chunks: string[] = [];
  return { write: (s: string) => (chunks.push(s), true), text: () => chunks.join('') };
}

describe('scripts/check-licenses.ts', () => {
  it.each([
    'MIT',
    'ISC',
    'Apache-2.0',
    'BSD-3-Clause',
    '0BSD',
    'Unlicense',
    'MPL-2.0',
    'OFL-1.1',
    '(MIT OR Apache-2.0)',
    'MIT AND ISC AND BSD-3-Clause',
    'GPL-2.0-only OR MIT',
    'MIT or Apache-2.0',
  ])('allows %s', (expression) => {
    expect(isAllowed(expression)).toBe(true);
  });

  it.each([
    'GPL-2.0-only',
    'MIT AND GPL-2.0-only',
    'SSPL-1.0',
    'BUSL-1.1',
    'CC-BY-NC-4.0',
    'UNKNOWN',
    'SEE LICENSE IN LICENSE',
    'Apache-2.0 WITH LLVM-exception',
    '(MIT',
    'MIT)',
    '',
  ])('refuses %j', (expression) => {
    expect(isAllowed(expression)).toBe(false);
  });

  it('lists the packages of every refused licence, sorted', () => {
    const report = { MIT: [pkg('a')], 'SSPL-1.0': [pkg('z-db', '2.0.0'), pkg('b-db')], UNKNOWN: [pkg('c')] };
    expect(violations(report)).toEqual([
      'b-db@1.0.0 (SSPL-1.0)',
      'c@1.0.0 (UNKNOWN)',
      'z-db@2.0.0 (SSPL-1.0)',
    ]);
  });

  it('reads the bot and web/, and fails when one of them has a refused licence', () => {
    const reports: Record<string, Record<string, LicensedPackage[]>> = {
      '.': { MIT: [pkg('hono')] },
      web: { 'BUSL-1.1': [pkg('chart')] },
    };
    const read = (dir: string) => reports[dir] ?? {};
    const out = sink();
    const err = sink();
    expect(main(read, out, err)).toBe(1);
    expect(out.text()).toBe('');
    expect(err.text()).toBe(
      'web: chart@1.0.0 (BUSL-1.1)\ncheck-licenses: 1 package(s) with a licence AGPL-3.0-only cannot include\n',
    );
    reports.web = { 'OFL-1.1': [pkg('@fontsource-variable/inter')] };
    const ok = sink();
    expect(main(read, ok, sink())).toBe(0);
    expect(ok.text()).toBe('check-licenses: every production dependency has an allowed licence\n');
  });
});
