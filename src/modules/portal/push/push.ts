import { and, eq, gt, gte, inArray, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { portalPrefs, pushSubscriptions, webSessions } from '../../../core/db/schema.ts';
import { ERROR_KEYS } from '../../../core/errorKeys.ts';
import { UserFacingError } from '../../../core/errors.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import type { Logger } from '../../../core/logger.ts';
import type { PortalLanguage, PortalPush, PushType } from '../api/types.ts';
import { DEFAULT_PUSH_PREFS } from '../prefs.ts';
import { portalStrings } from '../strings.ts';
import { Semaphore } from './semaphore.ts';
import {
  isPushEndpoint,
  pushHost,
  type PushOutcome,
  type PushSender,
  type PushSendOptions,
} from './sender.ts';

export const MAX_FAILURES = 5;
/** Sends at once for the whole process, whatever the number of callers. */
export const PUSH_POOL = 8;

export interface PushDeps {
  db: Db;
  /** Null without the VAPID keys (or without https): the pushes are off. */
  sender: PushSender | null;
  publicKey: string | null;
  /** Who may get a push now: everyone with the portal open, only the Admins with it closed. */
  admitted: (identityId: IdentityId) => Promise<boolean>;
  logger: Logger;
  now: () => Date;
}

export interface NewSubscription {
  identityId: IdentityId;
  /** hashToken of the session that subscribes. */
  sessionHash: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  language: PortalLanguage;
}

/** The same endpoint spelled one way: host in lower case, no default port, no fragment. */
export function normalizeEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    url.hash = '';
    return url.href;
  } catch {
    return endpoint;
  }
}

/** A push in the language of one subscription. */
export type PushRender = (language: PortalLanguage) => PortalPush;

type Prefs = {
  mention: boolean | null;
  event: boolean | null;
  ticket: boolean | null;
  staff: boolean | null;
};

/** Whether the person wants a push of this type; `request` always. */
export function wants(type: PushType, p: Prefs): boolean {
  switch (type) {
    case 'request':
    case 'follow':
      // Following a post or a forum is the choice itself.
      return true;
    case 'mention':
      return p.mention ?? DEFAULT_PUSH_PREFS.mention;
    case 'event':
      return p.event ?? DEFAULT_PUSH_PREFS.event;
    case 'ticket':
      return p.ticket ?? DEFAULT_PUSH_PREFS.ticket;
    case 'staff':
      return p.staff ?? DEFAULT_PUSH_PREFS.staff;
  }
}

/** The Web Push of the portal: the subscriptions of the browsers and the sending to people. */
export class PushService {
  private readonly deps: PushDeps;
  private readonly running = new Set<Promise<unknown>>();
  private readonly lanes = new Semaphore(PUSH_POOL);

  constructor(deps: PushDeps) {
    this.deps = deps;
  }

  get enabled(): boolean {
    return this.deps.sender !== null && this.deps.publicKey !== null;
  }

  /** The VAPID public key for PushManager.subscribe; never the private one. */
  get publicKey(): string | null {
    return this.enabled ? this.deps.publicKey : null;
  }

  async subscribe(input: NewSubscription): Promise<void> {
    if (!this.enabled) throw new UserFacingError(portalStrings.pushOff, { key: ERROR_KEYS.pushOff });
    const s = { ...input, endpoint: normalizeEndpoint(input.endpoint) };
    if (!isPushEndpoint(s.endpoint)) {
      throw new UserFacingError(portalStrings.pushUnsupported, { key: ERROR_KEYS.pushUnsupported });
    }
    await this.deps.db.transaction(async (tx) => {
      // Locks the row of the session: two subscriptions of one session wait for each other (READ COMMITTED would let
      // both deletes miss the insert of the other). A session revoked meanwhile has no row: nothing to write.
      const locked = await tx
        .select({ h: webSessions.tokenHash })
        .from(webSessions)
        .where(eq(webSessions.tokenHash, s.sessionHash))
        .for('update');
      if (locked.length === 0) return;
      // One subscription per session: a browser has one service worker on /portal/.
      await tx
        .delete(pushSubscriptions)
        .where(
          and(eq(pushSubscriptions.sessionHash, s.sessionHash), ne(pushSubscriptions.endpoint, s.endpoint)),
        );
      // One row per endpoint. Another person takes it over only with the same keys (a shared browser presents
      // them again); with other keys the row stays as it is and the answer does not tell.
      await tx
        .insert(pushSubscriptions)
        .values({ ...s, createdAt: this.deps.now(), failures: 0 })
        .onConflictDoUpdate({
          target: pushSubscriptions.endpoint,
          set: {
            identityId: s.identityId,
            sessionHash: s.sessionHash,
            p256dh: s.p256dh,
            auth: s.auth,
            language: s.language,
            failures: 0,
          },
          setWhere: or(
            eq(pushSubscriptions.identityId, s.identityId),
            and(eq(pushSubscriptions.p256dh, s.p256dh), eq(pushSubscriptions.auth, s.auth)),
          ),
        });
    });
  }

  /** Only a subscription of the person: an endpoint of someone else stays (the push route DELETE). */
  async unsubscribe(identityId: IdentityId, endpoint: string): Promise<void> {
    await this.deps.db
      .delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.identityId, identityId),
          inArray(pushSubscriptions.endpoint, [endpoint, normalizeEndpoint(endpoint)]),
        ),
      );
  }

  /** Work that must not hold the caller (a live event, a request): idle() waits for every one (the tests, and the stop of the portal module with a cap). */
  later(work: () => Promise<unknown>): void {
    const done: Promise<unknown> = Promise.resolve()
      .then(work)
      .catch((err: unknown) => this.deps.logger.warn({ err }, 'portal push failed'))
      .finally(() => this.running.delete(done));
    this.running.add(done);
  }

  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running]);
  }

  /**
   * One push to every subscription of a live session of these people who may get one now and whose choice for
   * `type` is on, each in the language of the profile, else the one of the subscription, else English;
   * at most PUSH_POOL at once for the whole process. What each outcome does to the subscription: record().
   */
  async toPeople(
    ids: readonly IdentityId[],
    type: PushType,
    render: PushRender,
    opts: PushSendOptions,
  ): Promise<Record<PushOutcome, number>> {
    const counts: Record<PushOutcome, number> = { ok: 0, gone: 0, failed: 0, transient: 0, error: 0 };
    const sender = this.deps.sender;
    if (sender === null || ids.length === 0) return counts;
    const rows = await this.deps.db
      .select({
        id: pushSubscriptions.id,
        identityId: pushSubscriptions.identityId,
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
        subscribedIn: pushSubscriptions.language,
        profile: portalPrefs.language,
        mention: portalPrefs.pushMention,
        event: portalPrefs.pushEvent,
        ticket: portalPrefs.pushTicket,
        staff: portalPrefs.pushStaff,
      })
      .from(pushSubscriptions)
      // Only a session still alive: the daily purge leaves an expired one (and its subscription) for up to a day.
      .innerJoin(
        webSessions,
        and(
          eq(webSessions.tokenHash, pushSubscriptions.sessionHash),
          gt(webSessions.expiresAt, this.deps.now()),
        ),
      )
      .leftJoin(portalPrefs, eq(portalPrefs.identityId, pushSubscriptions.identityId))
      .where(inArray(pushSubscriptions.identityId, [...new Set(ids)]));
    // Only who has a subscription is asked; one that cannot be asked is left out, the others go on.
    const allowed = new Set<IdentityId>();
    for (const id of new Set(rows.map((r) => r.identityId))) {
      try {
        if (await this.deps.admitted(id)) allowed.add(id);
      } catch (err) {
        this.deps.logger.warn({ err }, 'portal push admission failed');
      }
    }
    // A lane that fails counts as `error` and logs without the endpoint; the others finish.
    await Promise.all(
      rows
        .filter((r) => allowed.has(r.identityId) && wants(type, r))
        .map((r) =>
          this.lanes.run(async () => {
            try {
              const outcome = await sender.send(r, render(r.profile ?? r.subscribedIn ?? 'en'), opts);
              await this.record(r.id, outcome, pushHost(r.endpoint));
              counts[outcome]++;
            } catch (err) {
              counts.error++;
              // Only the kind of error: a database error carries the values of the query, endpoint included.
              const kind = err instanceof Error ? err.name : typeof err;
              this.deps.logger.warn({ kind, host: pushHost(r.endpoint) }, 'portal push lane failed');
            }
          }),
        ),
    );
    return counts;
  }

  /** Only the host in the log: the endpoint is the address of one browser. */
  private async record(id: string, outcome: PushOutcome, host: string): Promise<void> {
    const { db } = this.deps;
    switch (outcome) {
      case 'ok':
        await db
          .update(pushSubscriptions)
          .set({ lastOkAt: this.deps.now(), failures: 0 })
          .where(eq(pushSubscriptions.id, id));
        return;
      case 'gone':
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, id));
        return;
      case 'failed': {
        const [row] = await db
          .update(pushSubscriptions)
          .set({ failures: sql`${pushSubscriptions.failures} + 1` })
          .where(eq(pushSubscriptions.id, id))
          .returning({ failures: pushSubscriptions.failures });
        this.deps.logger.debug({ host, failures: row?.failures }, 'portal push refused');
        if (row && row.failures >= MAX_FAILURES) {
          // Conditional: an `ok` in between has already taken the count back to 0.
          await db
            .delete(pushSubscriptions)
            .where(and(eq(pushSubscriptions.id, id), gte(pushSubscriptions.failures, MAX_FAILURES)));
        }
        return;
      }
      case 'transient':
        this.deps.logger.debug({ host }, 'portal push not delivered this time');
        return;
      case 'error':
        // The sender logged it, without the endpoint; it does not count against the subscription.
        return;
    }
  }
}
