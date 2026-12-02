import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = resolve('scripts/check-neutral.sh');

/** The words the script looks for are put together here, so that this file does not trip the script itself. */
const w = (...parts: string[]) => parts.join('');

function folder(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'check-neutral-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function check(dir: string): { status: number | null; findings: string[]; summary: string } {
  const run = spawnSync('bash', [SCRIPT, dir], { encoding: 'utf8' });
  return { status: run.status, findings: run.stdout.split('\n').filter(Boolean), summary: run.stderr.trim() };
}

describe('scripts/check-neutral.sh', () => {
  it('passes a neutral tree, with the look-alikes and the exceptions written in the script', () => {
    const dir = folder({
      // An escaped newline before VAPID, INVALID, canvas, a longer number, a hex id: not the words.
      'src/a.ts':
        'const env = `A=${a}\\nVAPID=${b}`; // INVALID canvas invalidate\nconst n = 12681; const id = "a2681b";\n',
      // The base64 integrity hashes of a lockfile may hold any short word: only the long words are looked for there.
      'pnpm-lock.yaml': `integrity: sha512-AbC+${w('el', 'x')}Q/${w('NV', 'A')}z/${w('26', '81')}Q==\n`,
      LICENSE: `${w('Copyright (C) 2026 Alessandro Vet', 'tor and Frostpact contributors')}\n`,
      'web/public/icon.png': Buffer.from(`${w('EL', 'X')}\0${w('26', '81')}`),
      'scripts/check-neutral.sh': `# ${w('EL', 'X')} ${w('vet', 'tor')}\n`,
    });
    expect(check(dir)).toEqual({ status: 0, findings: [], summary: 'check-neutral: the tree is neutral' });
  });

  it('fails on every word of the spec, with one line per finding', () => {
    const dir = folder({
      'notes.md': [
        `[${w('EL', 'X')}] Nick in #${w('el', 'x')}-chat, e.${w('el', 'x')}R5`,
        `[${w('NV', 'A')}] and e.${w('nv', 'a')}.id`,
        `state ${w('26', '81')}`,
        `https://admin.${w('vet', 'tor')}.org`,
        `vps-${w('ion', 'os')}-xxl in /${w('opt/', 'el', 'x')}-bot`,
        `ghcr.io/${w('aless', 'vett')}/bot, ${w('eg', 'loo')}srl/${w('dots', 'comm')}`,
        `${w('Claude', '-Session')}: x, ${w('/Us', 'ers/')}someone`,
      ].join('\n'),
      'pnpm-lock.yaml': `resolution: ${w('vet', 'tor')}\n`,
    });
    const { status, findings, summary } = check(dir);
    expect(status).toBe(1);
    expect(findings.map((f) => f.replace(/:.*$/, ''))).toEqual([
      '[author-domain] notes.md',
      '[author-domain] pnpm-lock.yaml',
      '[server] notes.md',
      '[server-path] notes.md',
      '[owner] notes.md',
      '[company] notes.md',
      '[company-project] notes.md',
      '[session-trailer] notes.md',
      '[home-path] notes.md',
      '[state] notes.md',
      '[alliance] notes.md',
      '[alliance] notes.md',
      '[sister] notes.md',
      '[sister-lower] notes.md',
    ]);
    expect(findings).toContain(`[state] notes.md:3:state ${w('26', '81')}`);
    expect(summary).toBe('check-neutral: 14 finding(s)');
  });

  it('finds references to internal documents, and leaves the standards and a JavaScript chain alone', () => {
    const sign = '\u00a7';
    const dir = folder({
      'a.ts': [
        `// see ${w('sp', 'ec')} portal ${sign}7.3`,
        `// ${w('PR', '4')} and ${w('Ta', 'sk')} 7, ${w('Dec', 'ision')} B2`,
        `// the ${w('rin', 'forzi')} page, ${w('super', 'powers')}/plans`,
        `// a ${w('proto', 'type')} of the screen`,
      ].join('\n'),
      'b.ts': [
        `// RFC 5545 ${sign}3.1`,
        `Foo.${w('proto', 'type')}.bar = 1;`,
        'const PRODUCT = 4; // a Task list, the decision of a filter',
      ].join('\n'),
    });
    const { status, findings } = check(dir);
    expect(status).toBe(1);
    expect(findings.every((f) => f.startsWith('[internal-ref] a.ts:'))).toBe(true);
    expect(findings.map((f) => f.split(':')[1])).toEqual(['1', '1', '2', '3', '4']);
  });

  it('cuts the copyright notice out of its line and checks the rest, in a sentence too', () => {
    const notice = w('Copyright (C) 2026 Alessandro Vet', 'tor and Frostpact contributors');
    const dir = folder({
      LICENSE: `${notice}\n`,
      'README.md': `This project is released by ${notice}, under the AGPL.\n`,
      NOTICE: `${notice}, see ${w('vet', 'tor')}.org\n`,
    });
    const { status, findings } = check(dir);
    expect(status).toBe(1);
    expect(findings.map((f) => f.replace(/:.*$/, ''))).toEqual(['[author-domain] NOTICE']);
  });

  it('exits 2 when the folder does not exist', () => {
    const run = spawnSync('bash', [SCRIPT, join(tmpdir(), 'check-neutral-missing')], { encoding: 'utf8' });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('check-neutral: cannot read');
  });

  it('allows the two named files for internal-ref only', () => {
    const dir = folder({
      'drizzle/0010_event_attendance.sql': `-- ${w('Sp', 'ec')} admin-panel\n`,
      'drizzle/0011_new.sql': `-- ${w('Sp', 'ec')} admin-panel\n`,
      '.prettierignore': `${w('.super', 'powers')}/\n`,
      '.gitignore': `${w('.super', 'powers')}/\n`,
      'docs/.gitignore': `${w('.super', 'powers')}/\n`,
      'docs/.prettierignore': `${w('.super', 'powers')}/\n`,
      'a.ts': `// ${w('P', 'R')} #12, ${w('P', 'R')} 7\n`,
    });
    const { findings } = check(dir);
    expect(findings.map((f) => f.replace(/:.*$/, '')).sort()).toEqual([
      '[internal-ref] a.ts',
      '[internal-ref] docs/.gitignore',
      '[internal-ref] docs/.prettierignore',
      '[internal-ref] drizzle/0011_new.sql',
    ]);
  });

  it('reads only the tracked files of a git work tree', () => {
    const dir = folder({ 'a.ts': 'neutral\n', 'notes.txt': `${w('EL', 'X')}\n` });
    spawnSync('git', ['init', '-q'], { cwd: dir });
    spawnSync('git', ['add', 'a.ts'], { cwd: dir });
    expect(check(dir).status).toBe(0);
    spawnSync('git', ['add', 'notes.txt'], { cwd: dir });
    expect(check(dir)).toMatchObject({ status: 1, findings: [`[alliance] notes.txt:1:${w('EL', 'X')}`] });
  });
});
