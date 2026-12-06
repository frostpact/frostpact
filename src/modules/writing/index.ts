import type { BotModule } from '../../core/module.ts';
import { BridgeRepo } from '../bridge/repo.ts';
import { forumForMember } from './forumAccess.ts';
import { draftCommands, registerDraftHandlers } from './handlers/draft.ts';
import { downloadImage } from './images.ts';
import { writingParts } from './shared.ts';
import { PURGE_DRAFTS_EVERY_MS, PURGE_DRAFTS_JOB } from './writingService.ts';

/** The writing help of forum posts: /draft on Discord, and Help me write and Update with AI in the portal. */
export function createWritingModule(): BotModule {
  return {
    name: 'writing',
    commands: draftCommands,
    register(ctx) {
      const { service } = writingParts(ctx);
      ctx.scheduler.registerRecurring(PURGE_DRAFTS_JOB, PURGE_DRAFTS_EVERY_MS, (_payload, job) =>
        // The drafts, and the expired sessions of /draft (they hold the typed notes).
        Promise.all([service.purge(job.now), ctx.sessions.purgeExpired(job.now)]).then(() => undefined),
      );
      // Delete my data and /unregister (members module) delete the drafts of the person.
      ctx.userData.onErase('writing', (identityId) => service.eraseUser(identityId));
      const repo = new BridgeRepo(ctx.db);
      const on = ctx.config.enabledModules;
      registerDraftHandlers(ctx.router, {
        service,
        sessions: ctx.sessions,
        identities: ctx.identities,
        forum: (userId, forumId) =>
          forumForMember({ gateway: ctx.gateway, repo }, userId, forumId, new Date()),
        download: (url) => downloadImage(url),
        // Open in portal: the portal shows linked forums through the chat (bridge).
        portalUrl:
          on.includes('portal') && on.includes('bridge') ? (ctx.config.portalPublicUrl ?? null) : null,
      });
    },
  };
}
