import { and, count, desc, eq, gte, isNull, lt, lte } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { identities, portalNotifications } from '../../../core/db/schema.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import type { LiveBus } from '../../../core/live.ts';
import type { Logger } from '../../../core/logger.ts';
import type { Scheduler } from '../../../core/scheduler.ts';
import type { PortalNotification, PortalNotificationList, PortalNotificationType } from '../api/types.ts';

export const NOTIFICATION_DAYS = 30;
const LIST_MAX = 50;
const DAY_MS = 86_400_000;

export function toPortalNotification(row: typeof portalNotifications.$inferSelect): PortalNotification {
  return {
    id: String(row.id),
    type: row.type,
    params: row.params,
    createdAt: row.createdAt.toISOString(),
    read: row.readAt !== null,
  };
}

/** The bell of the portal: written by the notices, kept 30 days. */
export class PortalNotifications {
  private readonly deps: { db: Db; live: LiveBus; now: () => Date };

  constructor(deps: { db: Db; live: LiveBus; now: () => Date }) {
    this.deps = deps;
  }

  private since(): Date {
    return new Date(this.deps.now().getTime() - NOTIFICATION_DAYS * DAY_MS);
  }

  /**
   * A new notification; the stream of the person gets it at once (event `notification`). Null, and nothing
   * written or told, for a person who deleted their data: nobody will read it, and it would keep
   * names and reasons about them.
   */
  async add(
    identityId: IdentityId,
    type: PortalNotificationType,
    params: Record<string, string>,
  ): Promise<number | null> {
    const [person] = await this.deps.db
      .select({ erasedAt: identities.erasedAt })
      .from(identities)
      .where(eq(identities.id, identityId));
    if (person?.erasedAt != null) return null;
    const [row] = await this.deps.db
      .insert(portalNotifications)
      .values({ identityId, type, params, createdAt: this.deps.now() })
      .returning({ id: portalNotifications.id });
    if (!row) throw new Error('the notification was not saved');
    this.deps.live.publish({ kind: 'notice', identityId, notificationId: row.id });
    return row.id;
  }

  /** One notification of the person; another person's id gives null. */
  async get(identityId: IdentityId, id: number): Promise<PortalNotification | null> {
    const [row] = await this.deps.db
      .select()
      .from(portalNotifications)
      .where(and(eq(portalNotifications.id, id), eq(portalNotifications.identityId, identityId)));
    return row ? toPortalNotification(row) : null;
  }

  async list(identityId: IdentityId): Promise<PortalNotificationList> {
    const rows = await this.deps.db
      .select()
      .from(portalNotifications)
      .where(
        and(eq(portalNotifications.identityId, identityId), gte(portalNotifications.createdAt, this.since())),
      )
      .orderBy(desc(portalNotifications.id))
      .limit(LIST_MAX);
    return { notifications: rows.map(toPortalNotification), unread: await this.unread(identityId) };
  }

  async unread(identityId: IdentityId): Promise<number> {
    const [row] = await this.deps.db
      .select({ n: count() })
      .from(portalNotifications)
      .where(
        and(
          eq(portalNotifications.identityId, identityId),
          isNull(portalNotifications.readAt),
          gte(portalNotifications.createdAt, this.since()),
        ),
      );
    return row?.n ?? 0;
  }

  /** Read up to `upTo` (the newest the page showed): one that came after stays unread. The unread that are left. */
  async markRead(identityId: IdentityId, upTo: number): Promise<number> {
    await this.deps.db
      .update(portalNotifications)
      .set({ readAt: this.deps.now() })
      .where(
        and(
          eq(portalNotifications.identityId, identityId),
          lte(portalNotifications.id, upTo),
          isNull(portalNotifications.readAt),
        ),
      );
    return this.unread(identityId);
  }

  /** The daily job (portal.purge_notifications): what is older than 30 days goes. */
  async purge(): Promise<number> {
    const rows = await this.deps.db
      .delete(portalNotifications)
      .where(lt(portalNotifications.createdAt, this.since()))
      .returning({ id: portalNotifications.id });
    return rows.length;
  }
}

export const PURGE_NOTIFICATIONS_JOB = 'portal.purge_notifications';

/** Every day the notifications older than 30 days go; the log says how many, when there were some. */
export function registerNotificationPurge(
  scheduler: Scheduler,
  notifications: PortalNotifications,
  logger: Logger,
): void {
  scheduler.registerRecurring(PURGE_NOTIFICATIONS_JOB, DAY_MS, async () => {
    const removed = await notifications.purge();
    if (removed > 0) logger.info({ removed }, 'portal notifications purged');
  });
}
