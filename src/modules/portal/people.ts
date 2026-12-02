import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { identities, members } from '../../core/db/schema.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import { asIdentityId, isIdentityId, type IdentityId } from '../../core/identity/types.ts';
import { openSecret, sealSecret, SecretBoxError } from '../../core/secretBox.ts';
import type { BridgeRepo } from '../bridge/repo.ts';
import type { AllianceRepo } from '../structure/allianceRepo.ts';
import type { PortalPerson } from './auth/portalAuth.ts';
import type { PortalPersonPick } from './api/types.ts';
import { fold } from './chat/fold.ts';

/** Who a token of the people search points at: a member of the server, or a member of the portal without Discord. */
export type PersonRef = { kind: 'discord'; id: string } | { kind: 'portal'; id: IdentityId };

const AAD = 'portal-person-pick';
/** "p:" and a uuid: every sealed reference is this long, so a token never tells who has Discord. */
const REF_LENGTH = 38;

/** The opaque tokens of the people search: AES-256-GCM with a key of its own, never an id in clear. */
export class PeoplePicks {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    this.key = key;
  }

  seal(ref: PersonRef): string {
    const text = `${ref.kind === 'discord' ? 'd' : 'p'}:${ref.id}`.padEnd(REF_LENGTH, ' ');
    return sealSecret(text, this.key, AAD);
  }

  /** Null for a token that does not open, or that does not hold a reference. */
  open(token: string): PersonRef | null {
    let text: string;
    try {
      text = openSecret(token, this.key, AAD).trimEnd();
    } catch (err) {
      if (err instanceof SecretBoxError) return null;
      throw err;
    }
    const id = text.slice(2);
    if (text.startsWith('d:') && /^\d{1,20}$/.test(id)) return { kind: 'discord', id };
    if (text.startsWith('p:') && isIdentityId(id)) return { kind: 'portal', id: asIdentityId(id) };
    return null;
  }
}

export const MAX_PICKS = 10;
export interface PeopleDeps {
  db: Db;
  gateway: () => GuildGateway;
  picks: PeoplePicks;
  /** The approved members of the portal without Discord (BridgeRepo.portalPeople, the list the mentions route reads). */
  bridge: Pick<BridgeRepo, 'portalPeople'>;
  alliances: Pick<AllianceRepo, 'listActive'>;
}

/**
 * "Reported user" and Add user: the members of the server (the cache of the gateway, no
 * bots) and the approved members of the portal without Discord whose name has the text. Everyone the same: a name, the
 * tag of their alliance (null when they are not an approved member), an opaque token. Never the person who searches.
 */
export async function searchPeople(d: PeopleDeps, who: PortalPerson, q: string): Promise<PortalPersonPick[]> {
  const text = fold(q);
  // No cut before the order: the names that start with the text must not be lost behind others that only contain it.
  const found: { ref: PersonRef; name: string; allianceId: number | null }[] = [];
  for (const m of d.gateway().cachedMembers()) {
    if (m.bot || m.id === who.person.discordUserId) continue;
    if ([m.displayName, m.username].some((n) => fold(n).includes(text))) {
      found.push({ ref: { kind: 'discord', id: m.id }, name: m.displayName, allianceId: null });
    }
  }
  // The nicknames are compared in memory, not with LIKE: `%`, `_` and `\` are just characters.
  for (const p of await d.bridge.portalPeople()) {
    if (p.identityId === who.person.id || !fold(p.nickname).includes(text)) continue;
    found.push({ ref: { kind: 'portal', id: p.identityId }, name: p.nickname, allianceId: p.allianceId });
  }
  const starts = (name: string) => (fold(name).startsWith(text) ? 0 : 1);
  const top = found
    .sort((a, b) => starts(a.name) - starts(b.name) || a.name.localeCompare(b.name))
    .slice(0, MAX_PICKS);
  // Only the alliances that are active give a tag, the same for a person with Discord and one without.
  const active = new Map((await d.alliances.listActive()).map((a) => [a.id, a.tag]));
  const approved = await approvedAlliances(
    d.db,
    top.flatMap((f) => (f.ref.kind === 'discord' ? [f.ref.id] : [])),
  );
  return top.map((p) => {
    const allianceId = p.ref.kind === 'discord' ? (approved.get(p.ref.id) ?? null) : p.allianceId;
    return {
      token: d.picks.seal(p.ref),
      name: p.name,
      alliance: allianceId === null ? null : (active.get(allianceId) ?? null),
    };
  });
}

/** The alliance of each snowflake that is an approved member. */
async function approvedAlliances(db: Db, discordIds: readonly string[]): Promise<Map<string, number>> {
  if (discordIds.length === 0) return new Map();
  const rows = await db
    .select({ id: identities.discordUserId, allianceId: members.allianceId })
    .from(identities)
    .innerJoin(members, and(eq(members.identityId, identities.id), eq(members.status, 'approved')))
    .where(inArray(identities.discordUserId, [...discordIds]));
  return new Map(rows.flatMap((r) => (r.id === null ? [] : [[r.id, r.allianceId] as const])));
}
