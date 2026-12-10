/**
 * Throws unless `url` is a database on this machine and NODE_ENV is not production. `who` empties that database: the
 * end-to-end server, the schema of the rollback check.
 */
export function assertLocalDatabase(url: string, who: string): void {
  if (process.env.NODE_ENV === 'production') throw new Error(`${who} never runs with NODE_ENV=production`);
  const host = new URL(url.replace(/^postgres(ql)?:/, 'http:')).hostname;
  if (host !== 'localhost' && host !== '127.0.0.1')
    throw new Error(`${who} only runs on a local database, not ${host}`);
}
