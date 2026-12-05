import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { portalFollows } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';

/** Who follows a post of a linked forum (every message) or a linked forum (every new post). */
export class FollowRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Follows or stops following; the same change twice changes nothing. */
  async set(identityId: IdentityId, channelId: string, on: boolean): Promise<void> {
    if (on) {
      await this.db.insert(portalFollows).values({ identityId, channelId }).onConflictDoNothing();
      return;
    }
    await this.db
      .delete(portalFollows)
      .where(and(eq(portalFollows.identityId, identityId), eq(portalFollows.channelId, channelId)));
  }

  /** The posts and forums the person follows. */
  async followed(identityId: IdentityId): Promise<Set<string>> {
    const rows = await this.db
      .select({ channelId: portalFollows.channelId })
      .from(portalFollows)
      .where(eq(portalFollows.identityId, identityId));
    return new Set(rows.map((r) => r.channelId));
  }

  /** Who follows this post or this forum. */
  async followers(channelId: string): Promise<IdentityId[]> {
    const rows = await this.db
      .select({ id: portalFollows.identityId })
      .from(portalFollows)
      .where(eq(portalFollows.channelId, channelId))
      .orderBy(asc(portalFollows.identityId));
    return rows.map((r) => r.id);
  }
}
