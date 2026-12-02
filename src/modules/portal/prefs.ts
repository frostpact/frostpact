import { eq } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { portalPrefs } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { Actor } from '../../core/permissions.ts';
import type { PortalLanguage, PushPrefs } from './api/types.ts';

export const DEFAULT_PUSH_PREFS: PushPrefs = { mention: true, event: true, ticket: true, staff: false };

/** Who may turn the staff pushes on: the Admins, the Moderators, the R4 and the R5. */
export function offersStaffPush(actor: Actor): boolean {
  return actor.isAdmin || actor.isModerator || actor.level >= 4;
}

/** The choices of a person in the portal. */
export class PortalPrefs {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Null: the person never chose, the browser decides. */
  async language(identityId: IdentityId): Promise<PortalLanguage | null> {
    const [row] = await this.db.select().from(portalPrefs).where(eq(portalPrefs.identityId, identityId));
    return row?.language ?? null;
  }

  async setLanguage(identityId: IdentityId, language: PortalLanguage, now: Date): Promise<void> {
    await this.db
      .insert(portalPrefs)
      .values({ identityId, language, updatedAt: now })
      .onConflictDoUpdate({ target: portalPrefs.identityId, set: { language, updatedAt: now } });
  }

  /** The language and the pushes with one read. */
  async all(identityId: IdentityId): Promise<{ language: PortalLanguage | null; push: PushPrefs }> {
    const [row] = await this.db.select().from(portalPrefs).where(eq(portalPrefs.identityId, identityId));
    if (!row) return { language: null, push: { ...DEFAULT_PUSH_PREFS } };
    return {
      language: row.language,
      push: { mention: row.pushMention, event: row.pushEvent, ticket: row.pushTicket, staff: row.pushStaff },
    };
  }

  /** The pushes the person wants; without a row the defaults. */
  async push(identityId: IdentityId): Promise<PushPrefs> {
    const [row] = await this.db.select().from(portalPrefs).where(eq(portalPrefs.identityId, identityId));
    if (!row) return { ...DEFAULT_PUSH_PREFS };
    return { mention: row.pushMention, event: row.pushEvent, ticket: row.pushTicket, staff: row.pushStaff };
  }

  /** Changes some of the pushes; a person who never chose a language keeps none. */
  async setPush(identityId: IdentityId, patch: Partial<PushPrefs>, now: Date): Promise<void> {
    const set = {
      ...(patch.mention !== undefined && { pushMention: patch.mention }),
      ...(patch.event !== undefined && { pushEvent: patch.event }),
      ...(patch.ticket !== undefined && { pushTicket: patch.ticket }),
      ...(patch.staff !== undefined && { pushStaff: patch.staff }),
      updatedAt: now,
    };
    await this.db
      .insert(portalPrefs)
      .values({ identityId, ...set })
      .onConflictDoUpdate({ target: portalPrefs.identityId, set });
  }
}
