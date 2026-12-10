import { resetSchema, testDatabaseUrl } from './helpers/db.ts';

export default async function setup(): Promise<void> {
  await resetSchema(testDatabaseUrl());
}
