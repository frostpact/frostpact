import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildNotices, type LicenseReport } from '../../../web/scripts/third-party-notices.ts';

/** A fake package folder with the given files, as pnpm would list it. */
function folder(root: string, name: string, files: Record<string, string>): string {
  const dir = join(root, name.replace('/', '__'));
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return dir;
}

describe('web/scripts/third-party-notices.ts', () => {
  const root = mkdtempSync(join(tmpdir(), 'notices-'));

  it('lists every package by name with version, licence and the text of its licence files', () => {
    const report: LicenseReport = {
      MIT: [
        {
          name: 'zeta',
          versions: ['2.0.0'],
          paths: [folder(root, 'zeta', { LICENSE: 'Zeta licence text' })],
        },
        {
          name: 'alpha',
          versions: ['1.2.3'],
          paths: [
            folder(root, 'alpha', {
              'LICENSE.md': 'Alpha licence text',
              NOTICE: 'Alpha notice',
              'index.js': 'x',
            }),
          ],
        },
      ],
      'OFL-1.1': [
        {
          name: '@font/beta',
          versions: ['5.0.0'],
          paths: [folder(root, '@font/beta', { LICENSE: 'Font OFL text' })],
        },
      ],
    };
    const text = buildNotices(report);
    const at = (s: string) => text.indexOf(s);
    expect(text).toContain('alpha@1.2.3');
    expect(text).toContain('MIT');
    expect(text).toContain('Alpha licence text');
    expect(text).toContain('Alpha notice');
    expect(text).toContain('zeta@2.0.0');
    expect(text).toContain('Font OFL text');
    expect(text).toContain('OFL-1.1');
    expect(text).not.toContain("'x'");
    expect(at('@font/beta@5.0.0')).toBeLessThan(at('alpha@1.2.3'));
    expect(at('alpha@1.2.3')).toBeLessThan(at('zeta@2.0.0'));
  });

  it('fails naming a package without a readable licence file', () => {
    const report: LicenseReport = {
      MIT: [{ name: 'bare', versions: ['0.1.0'], paths: [folder(root, 'bare', { 'index.js': 'x' })] }],
    };
    expect(() => buildNotices(report)).toThrow(/bare@0\.1\.0/);
  });
});
