import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { mention } from '../../../core/identity/types.ts';
import { ApiError, invalidHook, plainText } from '../../../core/web/errors.ts';
import { addedDm, type AddPreview as ServicePreview } from '../../members/addService.ts';
import { reviewFlags, wasApprovedBefore } from '../../members/rules.ts';
import { membersStrings } from '../../members/strings.ts';
import type { AccountData } from '../../members/types.ts';
import { addBody, addDetailsBody, emptyBody, sessionParam } from '../api/schemas.ts';
import type { AddPreview, AddResult } from '../api/types.ts';
import { staffOwner, type AdminEnv } from '../auth/session.ts';
import { flagText } from '../read/members.ts';
import { textNames } from '../read/people.ts';
import { adminStrings } from '../strings.ts';
import { actionResult } from './result.ts';
import type { AdminServices } from './services.ts';

/**
 * Add member through MemberAddService, the service of /member add. Its preview is
 * a session of the SessionStore owned by the staff member who started it: another user's Confirm or Cancel does
 * not find it, and the service answers addExpired.
 */
export function mountAddRoutes(app: Hono<AdminEnv>, s: AdminServices): void {
  const { deps } = s;

  /** The preview of the service as the web shows it: the warnings of the review card and the DM it will send. */
  const toApi = async (preview: ServicePreview): Promise<AddPreview> => {
    if (preview.kind === 'missing') return preview;
    // The user is picked from the server by the Discord id: known to the bot or not yet.
    const identityId = preview.userId === null ? null : await deps.identities.byDiscord(preview.userId);
    const [alliance, member] = await Promise.all([
      deps.alliances.findByTag(preview.allianceTag),
      identityId === null ? null : deps.members.get(identityId),
    ]);
    const account: Pick<AccountData, 'dataSource' | 'kid' | 'ingameAllianceTag'> =
      preview.kind === 'found'
        ? {
            dataSource: 'whiteoutstats',
            kid: preview.player.kid,
            ingameAllianceTag: preview.player.allianceTag,
          }
        : { dataSource: 'manual', kid: null, ingameAllianceTag: null };
    // The rule of the registration (MemberRepo.register): approved once, coming back.
    const returning = wasApprovedBefore(member);
    const flags = alliance
      ? reviewFlags({
          allianceTag: alliance.tag,
          allianceKid: alliance.kid,
          account,
          previouslyApproved: returning,
          // No Discord id: the player joins through the portal.
          portal: preview.userId === null,
        })
      : [];
    const named =
      preview.kind === 'found'
        ? { nickname: preview.player.nickname, fid: preview.player.fid }
        : { nickname: preview.nickname, fid: preview.fid };
    // Nobody to message without Discord: no private message.
    const dm =
      preview.userId === null
        ? null
        : plainText(
            addedDm(preview.allianceTag, preview.rank, named, deps.modules.giftcodeRedeem),
            textNames(null),
          );
    const base = {
      sessionId: preview.sessionId,
      userId: preview.userId,
      allianceTag: preview.allianceTag,
      rank: preview.rank,
      flags: flags.map(flagText),
      dm,
    };
    if (preview.kind === 'manual') {
      return { ...base, kind: 'manual', nickname: preview.nickname, furnaceLevel: preview.furnaceLevel };
    }
    const p = preview.player;
    return {
      ...base,
      kind: 'found',
      player: {
        fid: p.fid,
        nickname: p.nickname,
        furnaceLevel: p.furnaceLevel,
        state: p.kid,
        allianceTag: p.allianceTag,
        allianceRank: p.allianceRank,
      },
    };
  };

  app.post('/api/admin/members/add', zValidator('json', addBody, invalidHook), async (c) => {
    const { actor } = c.var.staff;
    const body = c.req.valid('json');
    let tag: string | null = null;
    if (body.allianceId !== null) {
      // The panel names the alliance by id, /member add by tag: the service takes the tag.
      const alliance = await deps.alliances.findById(Number(body.allianceId));
      if (!alliance) throw new ApiError(404, 'not_found', adminStrings.allianceNotFound);
      tag = alliance.tag;
    }
    const preview = await deps.add.start(
      actor,
      { userId: body.userId, fid: body.fid, rank: body.rank, allianceTag: tag },
      deps.now(),
    );
    return c.json(await toApi(preview));
  });

  app.post(
    '/api/admin/members/add/:sessionId/details',
    zValidator('param', sessionParam, invalidHook),
    zValidator('json', addDetailsBody, invalidHook),
    async (c) => {
      const preview = await deps.add.enterDetails(
        c.req.valid('param').sessionId,
        // The preview is owned by the staff member of the session (the snowflake, or the identity without Discord).
        staffOwner(c.var.staff),
        c.req.valid('json'),
        deps.now(),
      );
      return c.json(await toApi(preview));
    },
  );

  app.post(
    '/api/admin/members/add/:sessionId/confirm',
    zValidator('param', sessionParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      const { actor } = c.var.staff;
      const done = await deps.add.confirm(c.req.valid('param').sessionId, actor, deps.now());
      const person = { id: done.identityId, discordUserId: done.userId };
      const notes = [...done.notes];
      // A player without Discord gets a personal link; the member is already added, so a failure is a note.
      let portalLink: AddResult['portalLink'] = null;
      if (done.userId === null && deps.portal !== null) {
        try {
          const alliance = await deps.alliances.findByTag(done.allianceTag);
          const link = await deps.portal.links.create(actor, person, alliance?.id ?? null, deps.now());
          portalLink = { url: link.url, expiresAt: link.expiresAt.toISOString() };
        } catch (error) {
          deps.logger.warn({ err: error }, 'portal link after add failed');
          notes.push(adminStrings.portalLinkFailed);
        }
      }
      const result: AddResult = {
        ...(await actionResult(
          s,
          membersStrings.addDone(mention(person), done.allianceTag, done.rank),
          notes,
        )),
        memberId: done.identityId,
        allianceTag: done.allianceTag,
        rank: done.rank,
        portalLink,
      };
      return c.json(result);
    },
  );

  app.post(
    '/api/admin/members/add/:sessionId/cancel',
    zValidator('param', sessionParam, invalidHook),
    zValidator('json', emptyBody, invalidHook),
    async (c) => {
      await deps.add.cancel(c.req.valid('param').sessionId, staffOwner(c.var.staff), deps.now());
      return c.body(null, 204);
    },
  );
}
