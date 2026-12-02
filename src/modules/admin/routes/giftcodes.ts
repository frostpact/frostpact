import { zValidator } from '@hono/zod-validator';
import type { Hono, MiddlewareHandler } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import type { GiftCodeService } from '../../giftcodes/giftCodeService.ts';
import { addedReply } from '../../giftcodes/handlers/giftcodes.ts';
import { giftcodesStrings } from '../../giftcodes/strings.ts';
import { addCodeBody, emptyBody, giftCodeParam, pauseQueueBody } from '../api/schemas.ts';
import type { AddCodeResult, QueueResult } from '../api/types.ts';
import type { AdminEnv } from '../auth/session.ts';
import { EMPTY_SNAPSHOT } from '../directory.ts';
import { GiftCodesReader } from '../read/giftcodes.ts';
import { staffScope } from '../scope.ts';
import { adminStrings, webRewrite } from '../strings.ts';
import { actionResult } from './result.ts';
import type { AdminServices } from './services.ts';

/**
 * The gift codes, shared by every alliance, with the results of the accounts in
 * scope; a code added and the queue paused or resumed through GiftCodeService, the service of /giftcode.
 */
export function mountGiftCodesRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;
  const reader = new GiftCodesReader({ db: deps.db, identities: deps.identities });
  /** The service of /giftcode; the routes are 404 while the giftcodes module is off. */
  const service = (): GiftCodeService => {
    if (!deps.modules.giftcodes || deps.giftcodes === null) {
      throw new ApiError(404, 'not_found', adminStrings.moduleOff);
    }
    return deps.giftcodes;
  };
  const moduleOn: MiddlewareHandler<AdminEnv> = async (_c, next) => {
    service();
    await next();
  };
  for (const path of ['/api/admin/giftcodes', '/api/admin/giftcodes/*']) app.use(path, moduleOn);
  /** The queue is the Admins': the reason of the verdict, before the service says no. */
  const adminOnly: MiddlewareHandler<AdminEnv> = async (c, next) => {
    if (!c.var.staff.actor.isAdmin) throw new ApiError(403, 'forbidden', adminStrings.queueAdmin);
    await next();
  };
  /** The names of the answer of an action already done: the last read of the server, never a 500 for it. */
  const names = async () =>
    s.directory.peek() ?? (await s.directory.snapshot().catch(() => null)) ?? EMPTY_SNAPSHOT;

  app.get('/api/admin/giftcodes', async (c) => {
    const alliances = await deps.alliances.list();
    const scope = staffScope(c.var.staff.actor, alliances);
    return c.json(await reader.list(scope, alliances, await s.directory.snapshot()));
  });

  app.get('/api/admin/giftcodes/:code', zValidator('param', giftCodeParam, invalidHook), async (c) => {
    const scope = staffScope(c.var.staff.actor, await deps.alliances.list());
    const detail = await reader.detail(c.req.valid('param').code, scope, await s.directory.snapshot());
    if (!detail) throw new ApiError(404, 'not_found', adminStrings.giftCodeNotFound);
    return c.json(detail);
  });

  app.post('/api/admin/giftcodes', zValidator('json', addCodeBody, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const result = await service().add(actor, c.req.valid('json').code);
    const dir = await names();
    const paused = result.added ? result.paused : (await reader.queue(dir)).paused;
    const counted = await reader.detail(
      result.code.code,
      staffScope(actor, await deps.alliances.list()),
      dir,
    );
    const answer: AddCodeResult = {
      ...(await actionResult(s, addedReply(result, service().redeems()))),
      added: result.added,
      code: counted?.code ?? reader.apiCode(result.code, undefined, dir, await reader.addedBy([result.code])),
      paused,
    };
    return c.json(answer);
  });

  app.post(
    '/api/admin/giftcodes/queue/pause',
    adminOnly,
    zValidator('json', pauseQueueBody, invalidHook),
    async (c) => {
      await service().pause(c.var.staff.actor, c.req.valid('json').note ?? null);
      const answer: QueueResult = {
        ...(await actionResult(s, webRewrite(giftcodesStrings.paused))),
        queue: await reader.queue(await names()),
      };
      return c.json(answer);
    },
  );

  app.post(
    '/api/admin/giftcodes/queue/resume',
    adminOnly,
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      await service().resume(c.var.staff.actor);
      const answer: QueueResult = {
        ...(await actionResult(s, giftcodesStrings.resumed)),
        queue: await reader.queue(await names()),
      };
      return c.json(answer);
    },
  );
}
