import type { BotModule } from '../../core/module.ts';
import { writingParts } from './shared.ts';
import { PURGE_DRAFTS_EVERY_MS, PURGE_DRAFTS_JOB } from './writingService.ts';

/** The writing help of forum posts: /draft on Discord, and Help me write and Update with AI in the portal. */
export function createWritingModule(): BotModule {
  return {
    name: 'writing',
    commands: [],
    register(ctx) {
      const { service } = writingParts(ctx);
      ctx.scheduler.registerRecurring(PURGE_DRAFTS_JOB, PURGE_DRAFTS_EVERY_MS, (_payload, job) =>
        service.purge(job.now),
      );
      // Delete my data and /unregister (members module) delete the drafts of the person.
      ctx.userData.onErase('writing', (identityId) => service.eraseUser(identityId));
    },
  };
}
