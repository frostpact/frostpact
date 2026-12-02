import { and, eq, gt } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { identityLinkRequests } from '../db/schema.ts';
import type { IdentityId } from './types.ts';

/** A Discord account that asks to take the portal member's place waits 24 hours. */
export const LINK_REQUEST_TTL_MS = 24 * 60 * 60_000;

export interface OpenLinkRequest {
  id: string;
  discordUserId: string;
  expiresAt: Date;
}

/** The Discord accounts that ask to be linked to a member of the portal: one open request per person. */
export class IdentityLinkRequests {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Saves the request; a newer one from the same person replaces the old one. */
  async request(identityId: IdentityId, discordUserId: string, now = new Date()): Promise<void> {
    const expiresAt = new Date(now.getTime() + LINK_REQUEST_TTL_MS);
    await this.db
      .insert(identityLinkRequests)
      .values({ identityId, discordUserId, createdAt: now, expiresAt })
      .onConflictDoUpdate({
        target: identityLinkRequests.identityId,
        set: { id: crypto.randomUUID(), discordUserId, createdAt: now, expiresAt },
      });
  }

  /** The request of the person, when it has not expired. */
  async open(identityId: IdentityId, now = new Date()): Promise<OpenLinkRequest | null> {
    const [row] = await this.db
      .select()
      .from(identityLinkRequests)
      .where(and(eq(identityLinkRequests.identityId, identityId), gt(identityLinkRequests.expiresAt, now)));
    return row ? { id: row.id, discordUserId: row.discordUserId, expiresAt: row.expiresAt } : null;
  }

  /** Deletes the request and gives its Discord user id, when it is open and the person's; null otherwise. */
  async take(id: string, identityId: IdentityId, now = new Date()): Promise<string | null> {
    const [row] = await this.db
      .delete(identityLinkRequests)
      .where(
        and(
          eq(identityLinkRequests.id, id),
          eq(identityLinkRequests.identityId, identityId),
          gt(identityLinkRequests.expiresAt, now),
        ),
      )
      .returning({ discordUserId: identityLinkRequests.discordUserId });
    return row?.discordUserId ?? null;
  }

  async deleteFor(identityId: IdentityId): Promise<void> {
    await this.db.delete(identityLinkRequests).where(eq(identityLinkRequests.identityId, identityId));
  }
}
