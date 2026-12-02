import { createHash } from 'node:crypto';
import type { Db } from '../../src/core/db/client.ts';
import { identities } from '../../src/core/db/schema.ts';
import type { IdentityId, Person } from '../../src/core/identity/types.ts';

/** A stable uuid for a test person: the same name gives the same id in every test. */
export function testIdentity(name: string): IdentityId {
  const h = createHash('sha1').update(`test-person:${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}` as IdentityId;
}

/** A test person with Discord: the name is also the fake snowflake the FakeGateway knows. */
export function personOf(name: string): Person {
  return { id: testIdentity(name), discordUserId: name };
}

/**
 * The people the tests use by name. truncateAll seeds them, so actorOf/personOf ids exist in the database. A test
 * that needs another name adds it here (or calls seedPeople with it).
 */
export const TEST_PEOPLE: readonly string[] = [
  'admin',
  'moderator',
  'staff',
  'seed',
  'c',
  'd',
  'e',
  'f',
  'g',
  'p',
  'r',
  't',
  'w',
  'z',
  'r4-elm',
  'r5-abc',
  'member',
  'r4',
  'r5',
  'peer',
  'intruder',
  'mod1',
  'bot-1',
  'some-bot',
  'guest-1',
  'p1',
  'u',
  'a',
  'creator',
  'admin-user',
  'admin-r5',
  'v1',
  'user-0',
  'user-1',
  'user-4',
  'user-5',
  'r5abc',
  'r4-abc',
  'abc-r4',
  'e1',
  'e2',
  'gone',
  'wait',
  'on',
  'off',
  'b',
  'a1',
  'late',
  'later',
  'm1',
  'u3',
  'g1',
  'g2',
  'abc-r5',
  'mod2',
  'd1',
  'helper',
  'a-bot',
  'ghost',
  'm2',
  'm3',
  'm4',
  'author-77',
  'abc5',
  'author',
  'reader',
  'diplomat',
  'other',
  'someone-else',
  ...Array.from({ length: 35 }, (_, i) => `u${i + 1}`),
  '200000000000000001',
  '200000000000000002',
  '200000000000000003',
  '200000000000000004',
  '200000000000000009',
  '200000000000000010',
  '300000000000000000',
  '300000000000000001',
  '300000000000000002',
  '300000000000000003',
  '300000000000000004',
  '300000000000000005',
  '300000000000000006',
  '300000000000000007',
  '300000000000000009',
  '300000000000000010',
  '300000000000000020',
  '300000000000000030',
  '300000000000000099',
];

export async function seedPeople(db: Db, names: readonly string[] = TEST_PEOPLE): Promise<void> {
  if (names.length === 0) return;
  await db
    .insert(identities)
    .values(names.map((n) => ({ id: testIdentity(n), discordUserId: n })))
    .onConflictDoNothing();
}

/** A person without Discord (a portal member to come): never reaches the gateway. */
export async function portalPerson(db: Db, name: string): Promise<Person> {
  const id = testIdentity(`portal:${name}`);
  await db.insert(identities).values({ id, discordUserId: null }).onConflictDoNothing();
  return { id, discordUserId: null };
}
