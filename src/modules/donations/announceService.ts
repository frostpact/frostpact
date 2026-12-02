import { z } from 'zod';
import type { AuditLog } from '../../core/audit.ts';
import { bestEffort } from '../../core/bestEffort.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { Logger } from '../../core/logger.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import type { SetupService } from '../structure/setupService.ts';
import {
  announcementKind,
  botLogLine,
  buildAnnouncement,
  displayName,
  gifOptions,
  type AnnouncementFacts,
} from './announcement.ts';
import {
  ANNOUNCE_JOB,
  GOAL_TYPES,
  type DonationRepo,
  type DonationRow,
  type PanelSettings,
} from './donationRepo.ts';
import type { DonationGifOptions } from './gif/options.ts';
import { goalProgress, paymentCoffees, percent, type GoalProgress } from './goal.ts';
import { formatCents, toCents } from './money.ts';
import { donationsStrings as s } from './strings.ts';

export type GifRenderer = (opts: DonationGifOptions) => Promise<Uint8Array>;

export interface AnnounceDeps {
  repo: Pick<DonationRepo, 'get' | 'markAnnounced' | 'monthTotalCents' | 'panelSettings'>;
  gateway: () => GuildGateway;
  setup: Pick<SetupService, 'channelId'>;
  audit: Pick<AuditLog, 'notify'>;
  logger: Logger;
  renderGif: GifRenderer;
}

const payloadSchema = z.object({ donationId: z.number().int().positive() });

/** Job donations.announce. */
export class AnnounceService {
  private readonly deps: AnnounceDeps;

  constructor(deps: AnnounceDeps) {
    this.deps = deps;
  }

  async announce(payload: unknown, now: Date): Promise<void> {
    const { donationId } = payloadSchema.parse(payload);
    const { repo, logger } = this.deps;
    const row = await repo.get(donationId);
    if (row === null || row.announcedAt !== null) return;
    const settings = await repo.panelSettings();
    const goal = await this.goal(row, settings);
    const kind = announcementKind(row);
    if (kind === null) {
      await repo.markAnnounced(row.id, now, null);
      await this.staffLine(row, settings, goal, false);
      return;
    }
    const channelId = await this.deps.setup.channelId(row.isTest ? 'bot-log' : 'supporters', null);
    if (channelId === null) {
      logger.warn({ donationId, test: row.isTest }, 'no channel for the donation announcement');
      if (!row.isTest) {
        await this.deps.audit.notify(s.supportersMissing);
        await this.staffLine(row, settings, goal, false);
      }
      return;
    }
    const facts: AnnouncementFacts = {
      kind,
      name: displayName(row),
      message: row.isPublic ? row.message : null,
      coffees: this.coffees(row, settings),
      goal,
      tierName: row.tierName,
      isTest: row.isTest,
      at: row.kofiAt,
    };
    const gif = await this.drawGif(facts, donationId);
    // A refusal from Discord fails this attempt: the scheduler tries again (5 attempts in all).
    const messageId = await this.deps
      .gateway()
      .sendMessage(channelId, buildAnnouncement(facts, { gif, kofiUrl: settings.kofiUrl }));
    await repo.markAnnounced(row.id, now, messageId);
    if (!row.isTest) await this.staffLine(row, settings, goal, true);
  }

  /** Share of the monthly goal before and after this payment; a test is shown as if it counted (never saved so). */
  private async goal(row: DonationRow, settings: PanelSettings): Promise<GoalProgress | null> {
    if (settings.goalCents === null || settings.goalCurrency !== row.currency) return null;
    if (!(GOAL_TYPES as readonly string[]).includes(row.type)) return null;
    const amount = toCents(row.amount);
    const total = (await this.deps.repo.monthTotalCents(row, row.currency)) + (row.isTest ? amount : 0);
    return goalProgress(total, amount, settings.goalCents);
  }

  /** Coffees at the Ko-fi price, only when the payment is in the goal currency (or there is no goal). */
  private coffees(row: DonationRow, settings: PanelSettings): number | null {
    return paymentCoffees(toCents(row.amount), row.currency, settings);
  }

  private async drawGif(facts: AnnouncementFacts, donationId: number): Promise<Uint8Array | null> {
    const started = Date.now();
    try {
      const gif = await this.deps.renderGif(gifOptions(facts));
      this.deps.logger.info(
        { donationId, ms: Date.now() - started, bytes: gif.length },
        'donation GIF drawn',
      );
      return gif;
    } catch (err) {
      this.deps.logger.warn({ err, donationId }, 'could not draw the donation GIF: posting without it');
      return null;
    }
  }

  private async staffLine(
    row: DonationRow,
    settings: PanelSettings,
    goal: GoalProgress | null,
    announced: boolean,
  ): Promise<void> {
    const month =
      goal !== null && settings.goalCents !== null && settings.goalCurrency !== null
        ? s.monthLine(percent(goal.after), formatCents(settings.goalCents), settings.goalCurrency)
        : null;
    await bestEffort(this.deps.logger, 'donation line in #bot-log', () =>
      this.deps.audit.notify(botLogLine(row, month, announced)),
    );
  }
}

export function registerAnnounceJob(scheduler: Pick<Scheduler, 'register'>, service: AnnounceService): void {
  scheduler.register(ANNOUNCE_JOB, (payload, job) => service.announce(payload, job.now));
}
