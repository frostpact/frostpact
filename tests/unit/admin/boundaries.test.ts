import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Every .ts file under a folder. */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
  });
}

/** The statements of a file without its comments, one per top-level declaration. */
function statements(path: string): string[] {
  const code = readFileSync(path, 'utf8')
    .replaceAll(/\/\*[\s\S]*?\*\//g, '')
    .replaceAll(/^\s*\/\/.*$/gm, '');
  return code.split('\n').filter((line) => /^\S/.test(line) && !/^[}\])|]/.test(line));
}

describe('the files of types shared with web/', () => {
  it.each(['src/core/web/apiTypes.ts', 'src/modules/admin/api/types.ts', 'src/modules/portal/api/types.ts'])(
    '%s holds only types',
    (path) => {
      const lines = statements(path);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(line, line).toMatch(/^(export type |export interface |import type )/);
      // Types come from apiTypes.ts or, for the portal, from errorKeys.ts (constants only, checked below).
      for (const line of lines.filter((l) => l.startsWith('import type'))) {
        expect(line, line).toMatch(/from '\.\.?\/[^']*(apiTypes|errorKeys)\.ts';$/);
      }
    },
  );

  it('src/core/errorKeys.ts, which the portal types import, imports nothing', () => {
    expect(readFileSync('src/core/errorKeys.ts', 'utf8')).not.toMatch(/^\s*(import|export\s.*\sfrom)\s/m);
  });
});

describe('the test sign-in can never reach production', () => {
  it('src/ never imports from tests/ and never mentions /auth/test', () => {
    for (const path of files('src')) {
      const text = readFileSync(path, 'utf8');
      expect(text, path).not.toMatch(/from '[^']*\/tests\//);
      expect(text, path).not.toContain('/auth/test');
    }
  });
});
