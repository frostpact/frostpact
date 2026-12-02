import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { assertDiscordUserId } from '../gateway/userIds.ts';
import { plain } from '../text.ts';
import { identities, playerAccounts } from '../db/schema.ts';
import { asIdentityId, isIdentityId, PORTAL_TOKEN, type IdentityId, type Person } from './types.ts';

export type LinkOutcome = 'linked' | 'already' | 'has_discord' | 'conflict';

const FK_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';
const isUniqueViolation = (err: unknown) =>
  (err as { code?: unknown; cause?: { code?: unknown } })?.code === UNIQUE_VIOLATION ||
  (err as { cause?: { code?: unknown } })?.cause?.code === UNIQUE_VIOLATION;
const isFkViolation = (err: unknown) =>
  (err as { code?: unknown; cause?: { code?: unknown } })?.code === FK_VIOLATION ||
  (err as { cause?: { code?: unknown } })?.cause?.code === FK_VIOLATION;

/**
 * Discord ids already resolved. A snowflake keeps its identity, with one exception: linkDiscord may
 * delete the identity that held it and move it to another, and drops the snowflake from this cache after the commit.
 */
const CACHE_LIMIT = 10_000;

/** Every person the bot knows. */
export class IdentityRepo {
  private readonly db: Db;
  private readonly cache = new Map<string, IdentityId>();

  constructor(db: Db) {
    this.db = db;
  }

  /** The identity of a Discord user, created the first time the bot meets them (any interaction, any author). */
  async forDiscord(discordUserId: string): Promise<IdentityId> {
    assertDiscordUserId(discordUserId, 'forDiscord');
    const known = await this.byDiscord(discordUserId);
    if (known) return known;
    await this.db.insert(identities).values({ discordUserId }).onConflictDoNothing();
    const created = await this.byDiscord(discordUserId);
    if (!created) throw new Error(`identity for ${discordUserId} vanished`);
    return created;
  }

  async byDiscord(discordUserId: string): Promise<IdentityId | null> {
    assertDiscordUserId(discordUserId, 'byDiscord');
    const hit = this.cache.get(discordUserId);
    if (hit) return hit;
    const [row] = await this.db
      .select({ id: identities.id })
      .from(identities)
      .where(eq(identities.discordUserId, discordUserId));
    if (!row) return null;
    if (this.cache.size >= CACHE_LIMIT) this.cache.clear();
    this.cache.set(discordUserId, row.id);
    return row.id;
  }

  /** A person without Discord: a new identity and nothing else. */
  async createPortal(): Promise<IdentityId> {
    const [row] = await this.db
      .insert(identities)
      .values({ discordUserId: null })
      .returning({ id: identities.id });
    if (!row) throw new Error('createPortal: the insert returned no row');
    return asIdentityId(row.id);
  }

  /**
   * Gives a person of the portal their Discord account. The snowflake may already have an
   * identity, created when that user touched the bot: when nothing points to it (its own login links, link requests
   * and preferences go with it, they cascade), it is deleted and the snowflake moves; when something else does (a
   * request, an answer, a row of the log), the link is refused. Two concurrent links of one snowflake: the loser
   * hits the unique index and also gets 'conflict'.
   */
  async linkDiscord(id: IdentityId, discordUserId: string): Promise<LinkOutcome> {
    assertDiscordUserId(discordUserId, 'linkDiscord');
    let outcome: LinkOutcome;
    try {
      outcome = await this.db.transaction(async (tx) => {
        const [target] = await tx.select().from(identities).where(eq(identities.id, id)).for('update');
        if (!target) throw new Error('linkDiscord: no such identity');
        if (target.discordUserId === discordUserId) return 'already' as const;
        if (target.discordUserId !== null) return 'has_discord' as const;
        const [other] = await tx.select().from(identities).where(eq(identities.discordUserId, discordUserId));
        if (other) {
          try {
            // A savepoint: a foreign key that refuses the delete must not end the transaction.
            await tx.transaction(async (sp) => {
              await sp.delete(identities).where(eq(identities.id, other.id));
            });
          } catch (err) {
            if (isFkViolation(err)) return 'conflict' as const;
            throw err;
          }
        }
        await tx.update(identities).set({ discordUserId }).where(eq(identities.id, id));
        return 'linked' as const;
      });
    } catch (err) {
      if (isUniqueViolation(err)) return 'conflict';
      throw err;
    }
    if (outcome === 'linked') this.cache.delete(discordUserId);
    return outcome;
  }

  async erased(id: IdentityId): Promise<boolean> {
    const [row] = await this.db
      .select({ at: identities.erasedAt })
      .from(identities)
      .where(eq(identities.id, id));
    return row?.at != null;
  }

  /** "Delete my data" of a person without Discord. */
  async markErased(id: IdentityId, now = new Date()): Promise<void> {
    await this.db
      .update(identities)
      .set({ erasedAt: now })
      .where(and(eq(identities.id, id), isNull(identities.discordUserId)));
  }

  /** "Delete my data" did not finish: the person can sign in and try again. */
  async unmarkErased(id: IdentityId): Promise<void> {
    await this.db.update(identities).set({ erasedAt: null }).where(eq(identities.id, id));
  }

  /** Deletes an identity nothing points to (a registration that failed half way); false when something does. */
  async deleteIfUnused(id: IdentityId): Promise<boolean> {
    try {
      const rows = await this.db
        .delete(identities)
        .where(eq(identities.id, id))
        .returning({ id: identities.id });
      return rows.length === 1;
    } catch (err) {
      if (isFkViolation(err)) return false;
      throw err;
    }
  }

  async person(id: IdentityId): Promise<Person | null> {
    const canonical = asIdentityId(id);
    return (await this.people([canonical])).get(canonical) ?? null;
  }

  async people(ids: readonly IdentityId[]): Promise<Map<IdentityId, Person>> {
    const unique = [...new Set(ids.map((id) => asIdentityId(id)))];
    if (unique.length === 0) return new Map();
    const rows = await this.db
      .select({ id: identities.id, discordUserId: identities.discordUserId })
      .from(identities)
      .where(inArray(identities.id, unique));
    return new Map(rows.map((r) => [r.id, { id: r.id, discordUserId: r.discordUserId }]));
  }

  /**
   * A person written in a custom id or a job payload: a uuid since migration 0012, a snowflake in what was stored
   * before it (review cards still open, pending reminders). Null when nobody matches.
   */
  async resolveArg(arg: string): Promise<IdentityId | null> {
    if (isIdentityId(arg)) {
      const id = asIdentityId(arg);
      return (await this.person(id)) ? id : null;
    }
    return this.byDiscord(arg);
  }

  /** A person in a message sent to Discord: the mention, or the main nickname with "(portal)". */
  async discordText(p: Person): Promise<string> {
    if (p.discordUserId !== null) return `<@${p.discordUserId}>`;
    return `${plain(await this.nickname(p.id))} (portal)`;
  }

  /** Stored text (audit targets) on its way to Discord: each portal token becomes the nickname. */
  async resolveTokens(text: string): Promise<string> {
    const ids = [...text.matchAll(PORTAL_TOKEN)].map((m) => m[1] as IdentityId);
    if (ids.length === 0) return text;
    const names = new Map<string, string>();
    for (const id of new Set(ids)) names.set(id.toLowerCase(), `${plain(await this.nickname(id))} (portal)`);
    return text.replace(
      PORTAL_TOKEN,
      (_, id: string) => names.get(id.toLowerCase()) ?? 'Portal member (portal)',
    );
  }

  /** The main nickname of a person, or "Portal member" when they have none (after Delete my data). */
  async nickname(id: IdentityId): Promise<string> {
    const [row] = await this.db
      .select({ nickname: playerAccounts.nickname })
      .from(playerAccounts)
      .where(and(eq(playerAccounts.identityId, id), eq(playerAccounts.kind, 'main')));
    return row?.nickname ?? 'Portal member';
  }
}
