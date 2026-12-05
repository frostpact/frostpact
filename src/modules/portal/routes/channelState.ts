import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import type { IdentityId } from '../../../core/identity/types.ts';
import { ApiError, invalidHook, webStrings } from '../../../core/web/errors.ts';
import { viewerOf } from '../../bridge/access.ts';
import { isForumPost } from '../../bridge/kinds.ts';
import { expectedRoleIds } from '../../members/roles.ts';
import { fold } from '../chat/fold.ts';
import { rowIdOf } from '../chat/ids.ts';
import { channelParam, followBody, mentionsQuery, muteBody, readBody } from '../api/schemas.ts';
import type { PortalMentionCandidate } from '../api/types.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { portalStrings } from '../strings.ts';
import { requireChat, type PortalServices } from './services.ts';

const MAX_CANDIDATES = 10;
/** The names that match, before the approved ones are chosen: a list a server of thousands cannot make long. */
const MAX_NAME_MATCHES = 500;

/** What a person has read, the channels they muted, and who they can mention. */
export function mountChannelStateRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  const forbidden = () => new ApiError(403, 'forbidden', portalStrings.forbidden);

  app.put(
    '/api/portal/channels/:id/read',
    zValidator('param', channelParam, invalidHook),
    zValidator('json', readBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const chat = requireChat(s);
      const channelId = c.req.valid('param').id;
      if (!(await chat.bridge.access.inChannel(viewerOf(who), channelId))) throw forbidden();
      // The id must be a message of this channel that the person can see: a bigger id, or one of another
      // channel, would hide messages that were never read.
      const rowId = rowIdOf(c.req.valid('json').lastReadId);
      const row = rowId === null ? null : await chat.bridge.repo.message(rowId);
      const visible = row && (row.status === 'sent' || row.authorIdentityId === who.person.id);
      if (!row || row.channelId !== channelId || !visible)
        throw new ApiError(400, 'invalid', webStrings.invalid);
      await chat.bridge.repo.markRead(who.person.id, channelId, row.id);
      return c.body(null, 204);
    },
  );

  app.put(
    '/api/portal/channels/:id/mute',
    zValidator('param', channelParam, invalidHook),
    zValidator('json', muteBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const chat = requireChat(s);
      const channelId = c.req.valid('param').id;
      const viewer = viewerOf(who);
      // A place, or a forum: the silence of a forum leaves it out of the badge of the Chat and takes the pushes of its
      // posts away.
      const place =
        (await chat.bridge.access.inChannel(viewer, channelId)) ??
        (await chat.bridge.access.inForum(viewer, channelId));
      if (!place) throw forbidden();
      await chat.bridge.repo.setMuted(who.person.id, channelId, c.req.valid('json').muted);
      return c.body(null, 204);
    },
  );

  app.put(
    '/api/portal/channels/:id/follow',
    zValidator('param', channelParam, invalidHook),
    zValidator('json', followBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const chat = requireChat(s);
      const channelId = c.req.valid('param').id;
      const viewer = viewerOf(who);
      // A post of a linked forum (every message), or a linked forum (every new post): nothing else is followed.
      const place = await chat.bridge.access.inChannel(viewer, channelId);
      const followable =
        (place !== null && isForumPost(place.link)) ||
        (await chat.bridge.access.inForum(viewer, channelId)) !== null;
      if (!followable) throw forbidden();
      await chat.bridge.repo.follows.set(who.person.id, channelId, c.req.valid('json').followed);
      return c.body(null, 204);
    },
  );

  app.get(
    '/api/portal/channels/:id/mentions',
    zValidator('param', channelParam, invalidHook),
    zValidator('query', mentionsQuery, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const chat = requireChat(s);
      const channelId = c.req.valid('param').id;
      const viewer = viewerOf(who);
      // A place, or a forum: the people a new post of the forum can mention.
      if (
        !(await chat.bridge.access.inChannel(viewer, channelId)) &&
        !(await chat.bridge.access.inForum(viewer, channelId))
      ) {
        throw forbidden();
      }
      const q = fold(c.req.valid('query').q.trim());
      const [view, people, refs] = await Promise.all([
        deps.gateway().permissionView(),
        chat.bridge.repo.portalPeople(),
        deps.allianceRoles(),
      ]);
      // A person without Discord is named: the participants of a ticket reach it through ticket_participants.
      const sees = (
        roleIds: readonly string[],
        discordUserId: string | null,
        administrator: boolean,
        identityId?: IdentityId,
      ) => chat.bridge.access.canView(view, { roleIds, discordUserId, administrator, identityId }, channelId);
      // The members on Discord come from what the gateway holds: a search never asks Discord. The text is compared
      // as text (no LIKE), so `%`, `_` and `\` are just characters.
      const named = deps
        .gateway()
        .cachedMembers()
        .filter((m) => !m.bot && m.id !== who.person.discordUserId)
        .map((m) => ({ info: m, names: [fold(m.displayName), fold(m.username)] }))
        .filter((m) => m.names.some((n) => n.includes(q)))
        .filter((m) => sees(m.info.roleIds, m.info.id, m.info.administrator))
        .sort(
          (a, b) =>
            Number(b.names.some((n) => n.startsWith(q))) - Number(a.names.some((n) => n.startsWith(q))) ||
            a.info.displayName.localeCompare(b.info.displayName),
        )
        .slice(0, MAX_NAME_MATCHES);
      // Only approved members: a person with Discord needs an approved registration too, asked once for all of them.
      const approved = await chat.bridge.repo.approvedDiscordIds(named.map((m) => m.info.id));
      const onDiscord: PortalMentionCandidate[] = named
        .filter((m) => approved.has(m.info.id))
        .map((m) => ({ token: `<@${m.info.id}>`, name: m.info.displayName, portal: false }));
      const onPortal: PortalMentionCandidate[] = people
        .filter((p) => p.identityId !== who.person.id && fold(p.nickname).includes(q))
        .filter((p) =>
          sees(
            [...expectedRoleIds({ allianceId: p.allianceId, rank: p.rank, status: 'approved' }, refs)],
            null,
            false,
            p.identityId,
          ),
        )
        .map((p) => ({ token: `<portal:${p.identityId}>`, name: p.nickname, portal: true }));
      const starts = (x: PortalMentionCandidate) => (fold(x.name).startsWith(q) ? 0 : 1);
      const candidates = [...onDiscord, ...onPortal]
        .sort((a, b) => starts(a) - starts(b) || a.name.localeCompare(b.name))
        .slice(0, MAX_CANDIDATES);
      return c.json({ people: candidates });
    },
  );
}
