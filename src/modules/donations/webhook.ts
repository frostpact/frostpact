import type { AuditLog } from '../../core/audit.ts';
import type { HttpRequest, HttpResponse } from '../../core/http.ts';
import type { Logger } from '../../core/logger.ts';
import type { DonationRepo } from './donationRepo.ts';
import { parseKofiPayload, readKofiData, tokenMatches } from './kofi.ts';
import { donationsStrings as s } from './strings.ts';

export const KOFI_WEBHOOK_PATH = '/webhooks/kofi';
/** A wrong token is logged every time and posted in #bot-log at most this often. */
export const WRONG_TOKEN_NOTICE_MS = 3_600_000;

/** A payment with the right token but an unreadable payload is posted in #bot-log at most this often. */
export const UNREADABLE_NOTICE_MS = 3_600_000;

export interface WebhookDeps {
  repo: Pick<DonationRepo, 'insertNew'>;
  audit: Pick<AuditLog, 'notify'>;
  logger: Logger;
  token: string;
  clock: () => Date;
}

/**
 * POST /webhooks/kofi. Never logs the payload: it carries the donor's email and the token.
 * 200 = saved or already saved (Ko-fi stops retrying); 503 = Ko-fi retries later.
 */
export class KofiWebhook {
  private readonly deps: WebhookDeps;
  private lastNoticeAt = Number.NEGATIVE_INFINITY;
  private lastUnreadableAt = Number.NEGATIVE_INFINITY;

  constructor(deps: WebhookDeps) {
    this.deps = deps;
  }

  async handle(req: HttpRequest): Promise<HttpResponse> {
    const { logger } = this.deps;
    const read = readKofiData(req.headers['content-type'], req.body);
    if (!read.ok) {
      logger.warn({ reason: read.reason }, 'Ko-fi webhook refused');
      return { status: read.status };
    }
    if (!tokenMatches(read.data.verification_token, this.deps.token)) {
      await this.wrongToken();
      return { status: 401 };
    }
    const parsed = parseKofiPayload(read.data);
    if (!parsed.ok) {
      logger.warn({ fields: parsed.fields }, 'Ko-fi webhook with fields the bot cannot read');
      await this.unreadable(parsed.fields);
      return { status: 400 };
    }
    const d = parsed.donation;
    try {
      const inserted = await this.deps.repo.insertNew(d, this.deps.clock());
      logger.info({ type: d.type, test: d.isTest, duplicate: !inserted }, 'Ko-fi webhook received');
      return { status: 200 };
    } catch (err) {
      logger.error({ err }, 'could not save a Ko-fi donation: Ko-fi will retry');
      return { status: 503 };
    }
  }

  private async wrongToken(): Promise<void> {
    this.deps.logger.warn('Ko-fi webhook with a wrong verification token');
    const now = this.deps.clock().getTime();
    if (now - this.lastNoticeAt < WRONG_TOKEN_NOTICE_MS) return;
    this.lastNoticeAt = now;
    await this.deps.audit.notify(s.wrongToken);
  }

  /** Field names only, never values: the payload carries the donor's email. A failed notice never changes the answer. */
  private async unreadable(fields: string[]): Promise<void> {
    const now = this.deps.clock().getTime();
    if (now - this.lastUnreadableAt < UNREADABLE_NOTICE_MS) return;
    this.lastUnreadableAt = now;
    try {
      await this.deps.audit.notify(s.unreadable(fields));
    } catch (err) {
      this.deps.logger.warn({ err }, 'could not post the unreadable Ko-fi payment notice');
    }
  }
}
