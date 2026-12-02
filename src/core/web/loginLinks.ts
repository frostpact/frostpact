import { randomBytes } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { loginLinks } from '../db/schema.ts';
import { asIdentityId, type IdentityId } from '../identity/types.ts';
import type { Logger } from '../logger.ts';
import type { Scheduler } from '../scheduler.ts';
import { hashToken } from './sessions.ts';

const DAY_MS = 86_400_000;
/** A personal link works for 7 days. */
export const LINK_TTL_MS = 7 * DAY_MS;
/** The hand-off to the staff panel works for 60 seconds. */
export const HANDOFF_TTL_MS = 60_000;
/** The code of a personal link or of a hand-off: 32 random bytes in base64url. */
export const LINK_CODE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** What a row of login_links is for, as the schema says it. */
type LinkPurpose = (typeof loginLinks.$inferSelect)['purpose'];

/**
 * Personal sign-in links of the portal: the code is given out once, the database keeps its SHA-256.
 * The same table holds the 60-second hand-off to the staff panel (`purpose = 'staff'`).
 */
export class LoginLinks {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** A new link for the person; their other personal links not yet used are deleted (a hand-off stays), so only one is live. */
  async create(
    identityId: IdentityId,
    createdBy: IdentityId | null,
    now = new Date(),
  ): Promise<{ code: string; expiresAt: Date }> {
    const code = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + LINK_TTL_MS);
    await this.db.transaction(async (tx) => {
      await tx
        .delete(loginLinks)
        .where(
          and(
            eq(loginLinks.identityId, identityId),
            eq(loginLinks.purpose, 'portal'),
            isNull(loginLinks.usedAt),
          ),
        );
      await tx.insert(loginLinks).values({
        tokenHash: hashToken(code),
        identityId,
        purpose: 'portal',
        createdBy,
        createdAt: now,
        expiresAt,
      });
    });
    return { code, expiresAt };
  }

  /** Uses the code: the person it belongs to, or null when it is unknown, used or expired. One UPDATE decides. */
  async consume(code: string, now = new Date()): Promise<IdentityId | null> {
    return this.use(code, 'portal', now);
  }

  /**
   * The hand-off to the staff panel: a code of 60 seconds for the person signed in on the
   * portal. Other codes are not touched: two taps or two tabs both work, and the daily cleanup removes the rest.
   */
  async createHandoff(identityId: IdentityId, now = new Date()): Promise<{ code: string; expiresAt: Date }> {
    const code = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + HANDOFF_TTL_MS);
    await this.db.insert(loginLinks).values({
      tokenHash: hashToken(code),
      identityId,
      purpose: 'staff',
      createdBy: identityId,
      createdAt: now,
      expiresAt,
    });
    return { code, expiresAt };
  }

  /** Uses a hand-off code: the person, or null when it is unknown, used or older than 60 seconds. */
  async consumeHandoff(code: string, now = new Date()): Promise<IdentityId | null> {
    return this.use(code, 'staff', now);
  }

  private async use(code: string, purpose: LinkPurpose, now: Date): Promise<IdentityId | null> {
    if (!LINK_CODE_SHAPE.test(code)) return null;
    const [row] = await this.db
      .update(loginLinks)
      .set({ usedAt: now })
      .where(
        and(
          eq(loginLinks.tokenHash, hashToken(code)),
          eq(loginLinks.purpose, purpose),
          isNull(loginLinks.usedAt),
          gt(loginLinks.expiresAt, now),
        ),
      )
      .returning({ identityId: loginLinks.identityId });
    return row ? asIdentityId(row.identityId) : null;
  }

  /** The link of the person that can still be used, without its code (which is not kept). */
  async live(identityId: IdentityId, now = new Date()): Promise<{ expiresAt: Date } | null> {
    const [row] = await this.db
      .select({ expiresAt: loginLinks.expiresAt })
      .from(loginLinks)
      .where(
        and(
          eq(loginLinks.identityId, identityId),
          eq(loginLinks.purpose, 'portal'),
          isNull(loginLinks.usedAt),
          gt(loginLinks.expiresAt, now),
        ),
      );
    return row ?? null;
  }

  /** Deletes every link of the person (Delete my data, a person blocked); returns how many. */
  async revokeIdentity(identityId: IdentityId): Promise<number> {
    const rows = await this.db
      .delete(loginLinks)
      .where(eq(loginLinks.identityId, identityId))
      .returning({ tokenHash: loginLinks.tokenHash });
    return rows.length;
  }

  /** The daily cleanup: links used or expired for more than a day. */
  async purge(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - DAY_MS);
    const rows = await this.db
      .delete(loginLinks)
      .where(
        or(
          and(isNotNull(loginLinks.usedAt), lt(loginLinks.usedAt, cutoff)),
          lt(loginLinks.expiresAt, cutoff),
        ),
      )
      .returning({ tokenHash: loginLinks.tokenHash });
    return rows.length;
  }
}

export const PURGE_LINKS_JOB = 'portal.purge_links';

/** The daily cleanup of the links, registered by the portal module. */
export function registerLinkPurge(scheduler: Scheduler, links: LoginLinks, logger: Logger): void {
  scheduler.registerRecurring(PURGE_LINKS_JOB, DAY_MS, async (_payload, job) => {
    const removed = await links.purge(job.now);
    if (removed > 0) logger.info({ removed }, 'login links purged');
  });
}
