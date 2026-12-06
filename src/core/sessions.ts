import { and, eq, gt, lt } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import { interactionSessions } from './db/schema.ts';

export const SESSION_TTL_MS = 15 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** State of multi-step forms: owned by one user, gone after 15 idle minutes. */
export class SessionStore {
  private readonly db: Db;
  private readonly ttlMs: number;

  constructor(db: Db, ttlMs = SESSION_TTL_MS) {
    this.db = db;
    this.ttlMs = ttlMs;
  }

  async create(userId: string, kind: string, data: unknown, now = new Date()): Promise<string> {
    await this.purgeExpired(now);
    const [row] = await this.db
      .insert(interactionSessions)
      .values({ discordUserId: userId, kind, data, expiresAt: this.expiry(now) })
      .returning({ id: interactionSessions.id });
    if (!row) throw new Error('could not create the session');
    return row.id;
  }

  /** Deletes the expired sessions (and with them what they held). */
  async purgeExpired(now = new Date()): Promise<void> {
    await this.db.delete(interactionSessions).where(lt(interactionSessions.expiresAt, now));
  }

  /** The session data, or null when it is unknown, expired, of another kind or of another user. */
  async get(id: string, userId: string, kind: string, now = new Date()): Promise<unknown> {
    if (!UUID.test(id)) return null;
    const [row] = await this.db.select().from(interactionSessions).where(eq(interactionSessions.id, id));
    if (!row || row.discordUserId !== userId || row.kind !== kind || row.expiresAt <= now) return null;
    return row.data;
  }

  /**
   * Takes the session in one atomic step: the first caller gets the data, any other gets null.
   * The session stays in the table, already expired, until `remove` (or `save`, to give it back).
   */
  async claim(id: string, userId: string, kind: string, now = new Date()): Promise<unknown> {
    if (!UUID.test(id)) return null;
    const [row] = await this.db
      .update(interactionSessions)
      .set({ expiresAt: new Date(0) })
      .where(
        and(
          eq(interactionSessions.id, id),
          eq(interactionSessions.discordUserId, userId),
          eq(interactionSessions.kind, kind),
          gt(interactionSessions.expiresAt, now),
        ),
      )
      .returning({ data: interactionSessions.data });
    return row ? row.data : null;
  }

  /** Replaces the data and gives the session another full lifetime. */
  async save(id: string, data: unknown, now = new Date()): Promise<void> {
    await this.db
      .update(interactionSessions)
      .set({ data, expiresAt: this.expiry(now) })
      .where(eq(interactionSessions.id, id));
  }

  async remove(id: string): Promise<void> {
    if (!UUID.test(id)) return;
    await this.db.delete(interactionSessions).where(eq(interactionSessions.id, id));
  }

  private expiry(now: Date): Date {
    return new Date(now.getTime() + this.ttlMs);
  }
}
