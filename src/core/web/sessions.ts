import { createHash, randomBytes } from 'node:crypto';
import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { webSessions } from '../db/schema.ts';
import type { Logger } from '../logger.ts';
import type { Scheduler } from '../scheduler.ts';

export type WebArea = 'admin' | 'portal';
export type WebSubjectKind = 'discord' | 'portal_member';

/** Who a session belongs to: today a Discord user (staff), later a portal member. */
export interface WebSubject {
  kind: WebSubjectKind;
  id: string;
}

export interface WebSession {
  area: WebArea;
  subject: WebSubject;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  /** A coarse label of the browser, for the devices of the portal. */
  device: string | null;
  /** The hash of the token: tells which of the sessions of a subject is the one of a request. */
  tokenHash: string;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
export interface SessionLimits {
  /** A session not used for this long ends. */
  idleMs: number;
  /** A session ends this long after it was created, even if used every day; null: never. */
  maxMs: number | null;
}

/** The panel: a session ends 30 days after it was created, even if used every day. */
export const SESSION_MAX_MS = 30 * DAY_MS;
/** The panel: 7 days idle, 30 at most. The portal: 90 days from the last use. */
export const SESSION_LIMITS: Record<WebArea, SessionLimits> = {
  admin: { idleMs: 7 * DAY_MS, maxMs: SESSION_MAX_MS },
  portal: { idleMs: 90 * DAY_MS, maxMs: null },
};
/** The limits of the panel, as before (the tests of the panel use them). */
export const SESSION_IDLE_MS = SESSION_LIMITS.admin.idleMs;
/** A request slides the session only when it was last seen longer ago than this. */
export const SESSION_TOUCH_MS = 5 * MINUTE_MS;
export const MAX_SESSIONS_PER_SUBJECT = 10;

/** SHA-256 in hex: the only form of the token in the database. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The end of a session seen at `at`: the idle limit, never past the maximum lifetime of its area. */
function endOf(area: WebArea, createdAt: Date, at: Date): Date {
  const { idleMs, maxMs } = SESSION_LIMITS[area];
  const idle = at.getTime() + idleMs;
  return new Date(maxMs === null ? idle : Math.min(idle, createdAt.getTime() + maxMs));
}

function tooOld(area: WebArea, createdAt: Date, now: Date): boolean {
  const { maxMs } = SESSION_LIMITS[area];
  return maxMs !== null && createdAt.getTime() + maxMs <= now.getTime();
}

function toSession(row: typeof webSessions.$inferSelect): WebSession {
  return {
    area: row.area,
    subject: { kind: row.subjectKind, id: row.subjectId },
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    expiresAt: row.expiresAt,
    device: row.device,
    tokenHash: row.tokenHash,
  };
}

/** Sessions of the web areas: the token is given out once and never stored. */
export class WebSessionStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** A new session; returns the token in clear text, for the cookie. The subject keeps its 10 newest sessions. */
  async create(
    area: WebArea,
    subject: WebSubject,
    now = new Date(),
    device: string | null = null,
  ): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.db.transaction(async (tx) => {
      await tx.insert(webSessions).values({
        tokenHash: hashToken(token),
        area,
        subjectKind: subject.kind,
        subjectId: subject.id,
        createdAt: now,
        lastSeenAt: now,
        expiresAt: endOf(area, now, now),
        device,
      });
      const oldest = tx
        .select({ tokenHash: webSessions.tokenHash })
        .from(webSessions)
        .where(this.ofSubject(area, subject.kind, subject.id))
        .orderBy(sql`${webSessions.createdAt} desc, ${webSessions.lastSeenAt} desc`)
        .offset(MAX_SESSIONS_PER_SUBJECT);
      await tx.delete(webSessions).where(inArray(webSessions.tokenHash, oldest));
    });
    return token;
  }

  /** The session of a token, or null when it is unknown, of another area, idle too long or too old. */
  async resolve(area: WebArea, token: string, now = new Date()): Promise<WebSession | null> {
    if (token.length === 0 || token.length > 128) return null;
    const [row] = await this.db
      .select()
      .from(webSessions)
      .where(eq(webSessions.tokenHash, hashToken(token)));
    if (!row || row.area !== area) return null;
    if (row.expiresAt <= now || tooOld(row.area, row.createdAt, now)) return null;
    return toSession(row);
  }

  /** Slides a session last seen more than 5 minutes ago; returns the new state, or null when nothing changed. */
  async touch(token: string, session: WebSession, now = new Date()): Promise<WebSession | null> {
    if (now.getTime() - session.lastSeenAt.getTime() <= SESSION_TOUCH_MS) return null;
    const expiresAt = endOf(session.area, session.createdAt, now);
    await this.db
      .update(webSessions)
      .set({ lastSeenAt: now, expiresAt })
      .where(eq(webSessions.tokenHash, hashToken(token)));
    return { ...session, lastSeenAt: now, expiresAt };
  }

  async revoke(token: string): Promise<void> {
    await this.db.delete(webSessions).where(eq(webSessions.tokenHash, hashToken(token)));
  }

  /** Ends every session of a subject in an area (Sign out everywhere, a portal member blocked). */
  async revokeSubject(area: WebArea, kind: WebSubjectKind, id: string): Promise<number> {
    const rows = await this.db
      .delete(webSessions)
      .where(this.ofSubject(area, kind, id))
      .returning({ tokenHash: webSessions.tokenHash });
    return rows.length;
  }

  /**
   * Ends every session of a member of the portal in one statement: the portal's and the panel's opened from the portal.
   * `keepToken` keeps that one session of the portal alive (the devices route, Sign out other devices).
   * Returns how many of the portal ended, the number the staff and the person see.
   */
  async revokePortalMember(identityId: string, keepToken: string | null = null): Promise<number> {
    const rows = await this.db
      .delete(webSessions)
      .where(
        and(
          eq(webSessions.subjectKind, 'portal_member'),
          eq(webSessions.subjectId, identityId),
          inArray(webSessions.area, ['portal', 'admin']),
          keepToken === null
            ? undefined
            : or(ne(webSessions.area, 'portal'), ne(webSessions.tokenHash, hashToken(keepToken))),
        ),
      )
      .returning({ area: webSessions.area });
    return rows.filter((r) => r.area === 'portal').length;
  }

  /** The sessions of a subject in an area, the most recently used first (the devices of the portal). */
  async listSubject(area: WebArea, kind: WebSubjectKind, id: string): Promise<WebSession[]> {
    const rows = await this.db
      .select()
      .from(webSessions)
      .where(this.ofSubject(area, kind, id))
      .orderBy(sql`${webSessions.lastSeenAt} desc`);
    return rows.map(toSession);
  }

  /** Ends every session of a subject but the one of `keepToken` (Sign out other devices). */
  async revokeOthers(area: WebArea, kind: WebSubjectKind, id: string, keepToken: string): Promise<number> {
    const rows = await this.db
      .delete(webSessions)
      .where(and(this.ofSubject(area, kind, id), ne(webSessions.tokenHash, hashToken(keepToken))))
      .returning({ tokenHash: webSessions.tokenHash });
    return rows.length;
  }

  /** The daily cleanup (job web.purge_sessions): idle or too old. */
  async purgeExpired(now = new Date()): Promise<number> {
    const rows = await this.db
      .delete(webSessions)
      .where(
        or(
          lt(webSessions.expiresAt, now),
          and(
            eq(webSessions.area, 'admin'),
            lt(webSessions.createdAt, new Date(now.getTime() - SESSION_MAX_MS)),
          ),
        ),
      )
      .returning({ tokenHash: webSessions.tokenHash });
    return rows.length;
  }

  private ofSubject(area: WebArea, kind: WebSubjectKind, id: string) {
    return and(eq(webSessions.area, area), eq(webSessions.subjectKind, kind), eq(webSessions.subjectId, id));
  }
}

export const PURGE_SESSIONS_JOB = 'web.purge_sessions';

/** The daily cleanup of the sessions, registered by app.ts for every area. */
export function registerSessionPurge(scheduler: Scheduler, store: WebSessionStore, logger: Logger): void {
  scheduler.registerRecurring(PURGE_SESSIONS_JOB, DAY_MS, async (_payload, job) => {
    const removed = await store.purgeExpired(job.now);
    if (removed > 0) logger.info({ removed }, 'web sessions purged');
  });
}
