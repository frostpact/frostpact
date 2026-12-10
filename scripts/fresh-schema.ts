// Empties the database of E2E_DATABASE_URL and applies the migrations of this version: the database on which
// scripts/check-rollback.sh runs the previous release. Like the end-to-end server, it only runs on a local database.
//   E2E_DATABASE_URL=postgres://... node scripts/fresh-schema.ts
import { assertLocalDatabase } from '../tests/helpers/localDatabase.ts';
import { resetSchema } from '../tests/int/helpers/db.ts';

const url = process.env.E2E_DATABASE_URL;
if (url === undefined || url === '') {
  console.error('fresh-schema: E2E_DATABASE_URL is not set');
  process.exit(2);
}
assertLocalDatabase(url, 'fresh-schema');
await resetSchema(url);
console.log('fresh-schema: the database has the schema of this version and no rows');
