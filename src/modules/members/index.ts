import { ButtonStyle, Events, type ButtonBuilder } from 'discord.js';
import type { BotModule } from '../../core/module.ts';
import type { JobOutcome, Scheduler } from '../../core/scheduler.ts';
import { DAY_MS, HOUR_MS } from '../structure/duration.ts';
import { AccountService } from './accountService.ts';
import { MemberAddService } from './addService.ts';
import { createMembersDeps } from './deps.ts';
import { accountCommands, registerAccountHandlers } from './handlers/account.ts';
import { registerAddHandlers } from './handlers/add.ts';
import { manageCommands, registerManageHandlers } from './handlers/manage.ts';
import { registerRegistrationHandlers } from './handlers/registration.ts';
import { quotaSeen, registerQuotaMetric } from './quota.ts';
import { ManageService } from './manageService.ts';
import { RECONCILE_JOB, ReconcileService } from './reconcileService.ts';
import { PENDING_REMINDER_JOB, RegistrationService } from './registrationService.ts';
import { ReviewService } from './reviewService.ts';
import { SYNC_FARMS_JOB, SYNC_MAIN_JOB, SyncService, type SyncReport } from './syncService.ts';
import { membersButton } from './ui.ts';

export function welcomeButtons(): ButtonBuilder[] {
  return [
    membersButton('register', 'Register', ButtonStyle.Success),
    membersButton('visitor', 'Visitor / Diplomat'),
    membersButton('profile', 'My profile'),
  ];
}

export function staffButtons(allianceId: number | null): ButtonBuilder[] {
  return [
    membersButton('pending', 'Pending requests', ButtonStyle.Primary, [allianceId ?? 'none']),
    membersButton('manage', 'Manage member'),
  ];
}

/** A sync that goes on (next batch, per-minute limit) leaves a follow-up `<job>:more`, which can leave its own. */
function syncFollowUp(type: string, report: SyncReport): JobOutcome | undefined {
  if (report.nextRunAt === null) return undefined;
  return { followUp: { runAt: report.nextRunAt, dedupeKey: `${type}:more` } };
}

/** The jobs members.sync_main (daily) and members.sync_farms (weekly). */
export function registerSyncJobs(scheduler: Scheduler, sync: SyncService): void {
  scheduler.registerRecurring(SYNC_MAIN_JOB, DAY_MS, async (_payload, job) =>
    syncFollowUp(SYNC_MAIN_JOB, await sync.syncMains(job.now)),
  );
  scheduler.registerRecurring(SYNC_FARMS_JOB, 7 * DAY_MS, async (_payload, job) =>
    syncFollowUp(SYNC_FARMS_JOB, await sync.syncFarms(job.now)),
  );
}

export function createMembersModule(): BotModule {
  let accounts: AccountService | undefined;
  return {
    name: 'members',
    commands: [...accountCommands, ...manageCommands],
    register(ctx) {
      const deps = createMembersDeps(ctx);
      const registration = new RegistrationService(deps);
      const review = new ReviewService(deps);
      const manage = new ManageService(deps);
      const add = new MemberAddService(deps, ctx.sessions);
      const sync = new SyncService(deps);
      const reconcile = new ReconcileService(deps);
      accounts = new AccountService(deps);

      ctx.panels.addButtons('welcome', 10, () => welcomeButtons());
      ctx.panels.addButtons('staff', 10, ({ allianceId }) => staffButtons(allianceId));

      ctx.scheduler.register(PENDING_REMINDER_JOB, (payload) => registration.handlePendingReminder(payload));
      registerSyncJobs(ctx.scheduler, sync);
      ctx.scheduler.registerRecurring(RECONCILE_JOB, 6 * HOUR_MS, async (_payload, job) => {
        await reconcile.runJob(job.now);
      });

      registerRegistrationHandlers(ctx, registration, review);
      registerAccountHandlers(ctx, accounts, deps.giftcodes);
      registerManageHandlers(ctx, manage, review, registerAddHandlers(ctx, add));
      // The quota that every lookup of the process saw, for /metrics.
      registerQuotaMetric(ctx.metrics, quotaSeen(ctx));
    },
    async onReady(ctx) {
      // The 6-hour run may be hours away: check the roles right after every start.
      await ctx.scheduler.enqueue(RECONCILE_JOB, new Date(), {}, { dedupeKey: `${RECONCILE_JOB}:startup` });
    },
    listen(client, ctx) {
      client.on(Events.GuildMemberRemove, (member) => {
        const service = accounts;
        if (!service || member.guild.id !== ctx.config.guildId) return;
        // Someone the bot never met has no registration: nothing to do.
        ctx.identities
          .byDiscord(member.id)
          .then((identityId) => (identityId === null ? undefined : service.handleLeave(identityId)))
          .catch((err: unknown) =>
            ctx.logger.error({ err, userId: member.id }, 'could not handle a member leaving'),
          );
      });
    },
  };
}
