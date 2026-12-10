import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertLocalDatabase } from '../../helpers/localDatabase.ts';

describe('assertLocalDatabase', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    'postgres://u:p@localhost:5432/db',
    'postgres://u:p@127.0.0.1:54329/db',
    'postgresql://u:p@localhost/db',
  ])('accepts %s', (url) => {
    vi.stubEnv('NODE_ENV', 'test');
    expect(() => assertLocalDatabase(url, 'the check')).not.toThrow();
  });

  it('refuses a database on another host', () => {
    vi.stubEnv('NODE_ENV', 'test');
    expect(() => assertLocalDatabase('postgres://u:p@db.example.org:5432/db', 'the check')).toThrow(
      'the check only runs on a local database, not db.example.org',
    );
  });

  it.each(['?host=db.example.org', '?hostaddr=10.0.0.1', '?sslmode=disable&host=db.example.org'])(
    'refuses a query that names another host: %s',
    (query) => {
      vi.stubEnv('NODE_ENV', 'test');
      expect(() => assertLocalDatabase(`postgres://u:p@localhost:5432/db${query}`, 'the check')).toThrow(
        /^the check only runs on a local database, not (db\.example\.org|10\.0\.0\.1)$/,
      );
    },
  );

  it('refuses to run with NODE_ENV=production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => assertLocalDatabase('postgres://u:p@localhost:5432/db', 'the check')).toThrow(
      'the check never runs with NODE_ENV=production',
    );
  });
});
