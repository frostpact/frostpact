import { AsyncLocalStorage } from 'node:async_hooks';
import type { Db } from './db/client.ts';
import { auditLog } from './db/schema.ts';
import type { IdentityRepo } from './identity/identityRepo.ts';
import { PORTAL_TOKEN, type IdentityId } from './identity/types.ts';
import type { LiveBus } from './live.ts';
import type { Logger } from './logger.ts';
import { plain } from './text.ts';

/**
 * Where the write comes from: inside a request of the web panel or of the portal `record`
 * adds `via: 'panel'` or `via: 'portal'` to the details, so the 44 places that write the audit log do not change.
 */
export const auditOrigin = new AsyncLocalStorage<'panel' | 'portal'>();

export interface RecordOptions {
  /** false: the row is stored and published on the live bus, but nothing is posted in #bot-log. */
  notify?: boolean;
  /** The person the row is about: the live event carries it, so only their streams react. */
  subject?: IdentityId;
  /**
   * The actor as #bot-log names them, when the caller knows it better than the log can read it now: after /unregister or
   * Delete my data the accounts that name a person without Discord are gone.
   */
  actorName?: string;
}

export interface AuditEntry {
  /** Null: the bot itself (the system). */
  actorId: IdentityId | null;
  action: string;
  target: string;
  details?: Record<string, unknown>;
  /**
   * The alliance the row is about: R4 and R5 see in Activity the rows of their alliance. Left
   * out or null: a row of the whole server, for the Admins only.
   */
  allianceId?: number | null;
}

export type BotLogSink = (text: string) => Promise<void>;

/** `who` is the text of the actor: 'system', a mention, or a nickname. */
export function formatAudit(e: AuditEntry, who: string): string {
  // Details can be text typed by people (reasons): shown as plain text in #bot-log, stored raw.
  const details = Object.entries(e.details ?? {})
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? plain(v) : String(v)}`)
    .join(', ');
  return `📝 **${e.action}** by ${who} → ${e.target}${details ? ` (${details})` : ''}`;
}

export class AuditLog {
  private readonly db: Db;
  private readonly sink: BotLogSink;
  private readonly logger: Logger;
  private readonly live: LiveBus | null;
  private readonly identities: IdentityRepo;

  constructor(db: Db, sink: BotLogSink, logger: Logger, live: LiveBus | null, identities: IdentityRepo) {
    this.db = db;
    this.sink = sink;
    this.logger = logger;
    this.live = live;
    this.identities = identities;
  }

  async record(entry: AuditEntry, options: RecordOptions = {}): Promise<void> {
    const via = auditOrigin.getStore();
    const details = via !== undefined ? { ...entry.details, via } : entry.details;
    const stored: AuditEntry = { ...entry, ...(details !== undefined && { details }) };
    const allianceId = stored.allianceId ?? null;
    await this.db.insert(auditLog).values({
      actorId: stored.actorId,
      action: stored.action,
      target: stored.target,
      details: stored.details ?? {},
      allianceId,
    });
    this.live?.publish({
      kind: 'audit',
      action: stored.action,
      allianceId,
      ...(options.subject !== undefined && { subject: options.subject }),
    });
    if (options.notify !== false) await this.notify(await this.botLogText(stored, options.actorName));
  }

  /**
   * The #bot-log line. The row is already written and callers rely on `record` not failing after that: when the
   * names cannot be read, the line keeps a neutral actor and the stored target.
   */
  private async botLogText(stored: AuditEntry, actorName?: string): Promise<string> {
    try {
      const who = stored.actorId === null ? 'system' : (actorName ?? (await this.actorText(stored.actorId)));
      return await this.identities.resolveTokens(formatAudit(stored, who));
    } catch (err) {
      this.logger.warn({ err }, 'could not build the #bot-log text');
      return formatAudit(stored, stored.actorId === null ? 'system' : 'someone');
    }
  }

  private async actorText(id: IdentityId): Promise<string> {
    const person = await this.identities.person(id);
    return person ? this.identities.discordText(person) : 'someone';
  }

  /**
   * Posts to #bot-log; failures are logged, never thrown. True when the sink took the text: without a #bot-log
   * channel the sink of the app drops it, and that counts as done.
   */
  async notify(text: string): Promise<boolean> {
    try {
      // An identity uuid never reaches Discord, whichever path built the text.
      const safe = text.replace(PORTAL_TOKEN, '<portal:…>');
      await this.sink(safe.length > 2000 ? `${safe.slice(0, 1997)}...` : safe);
      return true;
    } catch (err) {
      this.logger.warn({ err }, 'could not post to #bot-log');
      return false;
    }
  }
}
