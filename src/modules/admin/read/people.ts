import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { identities, playerAccounts } from '../../../core/db/schema.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import { asIdentityId, PORTAL_TOKEN, type IdentityId, type Person } from '../../../core/identity/types.ts';
import type { PersonRef } from '../../../core/web/apiTypes.ts';
import type { NameLookup } from '../../../core/web/errors.ts';
import type { MemberRow } from '../../members/types.ts';
import type { Member } from '../api/types.ts';
import type { DirectorySnapshot } from '../directory.ts';

/** A person a read names: the identity, the snowflake when they have Discord, the nickname of the main account. */
export interface NamedPerson extends Person {
  nickname: string | null;
}

/** The people of one answer, by identity: read once for the whole answer (readPeople). */
export type People = ReadonlyMap<IdentityId, NamedPerson>;

export interface PeopleDeps {
  db: Db;
  identities: IdentityRepo;
}

/** The people behind some ids (null: the bot), with one read of the identities and one of the main nicknames. */
export async function readPeople(deps: PeopleDeps, ids: Iterable<IdentityId | null>): Promise<People> {
  const wanted = [...new Set([...ids].filter((id): id is IdentityId => id !== null))];
  if (wanted.length === 0) return new Map();
  const [people, mains] = await Promise.all([
    deps.identities.people(wanted),
    deps.db
      .select({ id: playerAccounts.identityId, nickname: playerAccounts.nickname })
      .from(playerAccounts)
      .where(and(inArray(playerAccounts.identityId, wanted), eq(playerAccounts.kind, 'main'))),
  ]);
  const nicknames = new Map(mains.map((m) => [m.id, m.nickname]));
  return new Map([...people].map(([id, p]) => [id, { ...p, nickname: nicknames.get(id) ?? null }]));
}

/**
 * The name of a person on the panel: the display name in the server, else `fallback` (a nickname), else the snowflake
 * as before the identities (someone who left the server), else the identity id.
 */
export function displayName(p: Person, dir: DirectorySnapshot, fallback: string | null): string {
  const sf = p.discordUserId;
  return (sf === null ? null : dir.name(sf)) ?? fallback ?? sf ?? p.id;
}

/** Who did something: the bot (null), a person by their server name, by the main nickname, or by the id. */
export function personRef(id: IdentityId | null, people: People, dir: DirectorySnapshot): PersonRef {
  if (id === null) return { id: 'system', name: 'The bot' };
  const p = people.get(id);
  return { id, name: displayName(p ?? { id, discordUserId: null }, dir, p?.nickname ?? null) };
}

/** How the panel names a person without Discord who has no main account any more, as #bot-log does. */
const NO_MAIN_ACCOUNT = 'Portal member (portal)';

/**
 * The names plainText puts in stored texts on the panel: users by their server name, a person without Discord as
 * `{nickname} (portal)` when `people` has them with a main account, else "@Portal member (portal)".
 */
export function textNames(dir: DirectorySnapshot | null, people?: People): NameLookup {
  return {
    user: (id) => dir?.name(id) ?? null,
    channel: () => null,
    portal: (id) => {
      const nickname = people?.get(asIdentityId(id))?.nickname;
      return nickname ? `${nickname} (portal)` : NO_MAIN_ACCOUNT;
    },
  };
}

/** The identities of the `<portal:uuid>` tokens in some texts, to read with readPeople before naming them. */
export function portalIds(texts: Iterable<string>): IdentityId[] {
  const ids = new Set<IdentityId>();
  for (const text of texts) {
    for (const m of text.matchAll(PORTAL_TOKEN)) ids.add(asIdentityId(m[1] ?? ''));
  }
  return [...ids];
}

/** The texts of an audit row that can name a person: its target and the text values of its details. */
export function rowTexts(row: { target: string; details: Record<string, unknown> }): string[] {
  return [row.target, ...Object.values(row.details).filter((v): v is string => typeof v === 'string')];
}

/** A member as the API shows it; `fallbackName` for who left the server. */
export function toApiMember(
  row: MemberRow,
  dir: DirectorySnapshot,
  fallbackName: string | null,
  people: People,
): Member {
  const sf = row.discordUserId;
  return {
    id: row.identityId,
    discordUserId: sf,
    discordName: displayName({ id: row.identityId, discordUserId: sf }, dir, fallbackName),
    inServer: sf !== null && dir.inServer(sf),
    allianceId: String(row.allianceId),
    rank: row.rank,
    status: row.status,
    hasReviewCard: row.reviewMessageId !== null,
    requestedAt: row.requestedAt.toISOString(),
    approvedBy: row.approvedBy === null ? null : personRef(row.approvedBy, people, dir),
    approvedAt: row.approvedAt?.toISOString() ?? null,
    rejectedReason: row.rejectedReason,
    rejectedAt: row.rejectedAt?.toISOString() ?? null,
    previouslyApproved: row.previouslyApproved,
    diplomat: sf !== null && dir.isDiplomat(sf),
  };
}

/** A log target that is one person alone: `<@snowflake>`, or `<portal:uuid>` for a person without Discord. */
const TARGET = /^(?:<@!?(\d+)>|<portal:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>)$/i;

/** The person a target is about: the snowflake of a mention, or the identity of a portal token. */
function targetOf(target: string): { discordUserId: string } | { identityId: IdentityId } | null {
  const m = TARGET.exec(target);
  if (!m) return null;
  return m[1] !== undefined ? { discordUserId: m[1] } : { identityId: asIdentityId(m[2] ?? '') };
}

/**
 * The identity of each target about one person, by target: a portal token is the identity, a mention is joined on
 * identities.discord_user_id. A target about nobody the bot knows is left out.
 */
export async function targetIdentities(db: Db, targets: Iterable<string>): Promise<Map<string, IdentityId>> {
  const out = new Map<string, IdentityId>();
  const bySnowflake = new Map<string, string[]>();
  for (const target of new Set(targets)) {
    const t = targetOf(target);
    if (t === null) continue;
    if ('identityId' in t) out.set(target, t.identityId);
    else bySnowflake.set(t.discordUserId, [...(bySnowflake.get(t.discordUserId) ?? []), target]);
  }
  if (bySnowflake.size === 0) return out;
  const rows = await db
    .select({ id: identities.id, discordUserId: identities.discordUserId })
    .from(identities)
    .where(inArray(identities.discordUserId, [...bySnowflake.keys()]));
  for (const r of rows) {
    for (const target of bySnowflake.get(r.discordUserId ?? '') ?? []) out.set(target, r.id);
  }
  return out;
}
