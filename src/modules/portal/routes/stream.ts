import type { Context, Hono } from 'hono';
import type { ChatLiveEvent, ForumLiveEvent, LiveEvent, NoticeLiveEvent } from '../../../core/live.ts';
import type { ForumEventData } from '../api/types.ts';
import type { PermissionView } from '../../../core/gateway/types.ts';
import type { PortalPerson } from '../auth/portalAuth.ts';
import { viewerOf } from '../../bridge/access.ts';
import { portalSessionAlive, requireApproved, type PortalEnv } from '../auth/session.ts';
import type { PortalServices } from './services.ts';

/** The permissions of the moment of an event, read once for every stream that asks. */
interface SeenView {
  view: PermissionView | null;
  ready: Promise<PermissionView | null>;
}
const views = new WeakMap<LiveEvent, SeenView>();

/** `Last-Event-ID` (what a reconnecting EventSource sends) or `?after=`: an id a row of the chat can have. */
const after = (c: Context): number | null => {
  const value = c.req.header('Last-Event-ID') ?? c.req.query('after');
  return value !== undefined && /^\d{1,18}$/.test(value) ? Number(value) : null;
};

/** The stream of one session: the chat, the forums (`forum`), the bell (`notification`) and `invalidate`; without the chat only the last two. */
export function mountStreamRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  app.get('/api/portal/stream', async (c) => {
    const ctx = requireApproved(c);
    const me = ctx.who.person.id;
    const chat = s.chat;
    const read = async (who: PortalPerson) => ({
      viewer: viewerOf(who),
      visible:
        chat === null || who.member?.status !== 'approved'
          ? new Set<string>()
          : await chat.bridge.access.visibleIds(viewerOf(who)),
    });
    let { viewer, visible } = await read(ctx.who);
    // Every minute: the session is checked again (without sliding it) and the roles and channels of the person are
    // read again. Between two checks every event is still tested against the permissions of the moment.
    const alive = async () => {
      const who = await portalSessionAlive(s.session, ctx.token);
      if (who === null) return false;
      ({ viewer, visible } = await read(who));
      return true;
    };
    const mine = (event: LiveEvent): event is ChatLiveEvent | NoticeLiveEvent | ForumLiveEvent =>
      (event.kind === 'notice' && event.identityId === me) ||
      // A forum of the portal changed: who sees it is decided for each event (see `accepts`).
      (chat !== null && event.kind === 'forum' && chat.bridge.linked.has(event.forumId)) ||
      (chat !== null &&
        event.kind === 'chat' &&
        chat.bridge.linked.has(event.channelId) &&
        // The channels of the chat keep the set of the check, so a burst of channels the person does not see does not
        // fill their queue. A ticket or a thread is decided for each event (see `accepts`).
        (chat.bridge.linked.place(event.channelId)?.kind !== 'linked' || visible.has(event.channelId)) &&
        (event.onlyFor === null || event.onlyFor === me));
    // A ticket or a thread counts for the queue only if the person sees it in the permissions of this event (a fresh
    // view, read once per event for all the streams; the participants are in memory). A burst in the tickets of others
    // (a deletion of data) must not close the stream, and an overwrite just written (Add user, Discord linked) counts.
    const sees = (event: ChatLiveEvent | ForumLiveEvent, channelId: string): boolean | Promise<boolean> => {
      let entry = views.get(event);
      if (entry === undefined) {
        const next: SeenView = { view: null, ready: Promise.resolve(null) };
        // One warning per event, not per stream: a view that fails is no view, so the event is not sent here.
        next.ready = chat!.bridge.deps
          .gateway()
          .permissionView()
          .then((v) => (next.view = v))
          .catch((err: unknown) => {
            s.deps.logger.warn({ err }, 'stream view not read');
            return null;
          });
        entry = next;
        views.set(event, entry);
      }
      const can = (v: PermissionView | null) =>
        v !== null && chat!.bridge.access.canView(v, viewer, channelId);
      // The events after the first find the view ready: a decision without a promise, so no chain. Inside one publish
      // every stream finds the same promise and waits for it.
      return entry.view !== null ? can(entry.view) : entry.ready.then(can);
    };
    // Someone linked Discord: the roles, the Discord id and the tickets of the person change, so her streams read her
    // again now, not at the next check.
    const linkedDiscord = (event: LiveEvent) =>
      event.kind === 'audit' && event.action === 'portal.discord.linked' && event.subject === me;
    // The loading of a forum publishes one event per post (a burst of hundreds). While an event of a forum waits in the
    // queue of this stream, the next ones of that forum add nothing: the page reads the forum when the waiting one is
    // written, which is after them. Without this the burst would fill the queue and close the stream.
    const waiting = new Set<string>();
    const seesForum = (event: ForumLiveEvent): boolean | Promise<boolean> => {
      if (waiting.has(event.forumId)) return false;
      const decide = (ok: boolean) => {
        // Checked again here: a second event may have been decided while the view was read.
        if (!ok || waiting.has(event.forumId)) return false;
        waiting.add(event.forumId);
        return true;
      };
      const seen = sees(event, event.forumId);
      return typeof seen === 'boolean' ? decide(seen) : seen.then(decide);
    };
    const accepts = (event: LiveEvent): boolean | Promise<boolean> => {
      if (linkedDiscord(event)) return true;
      if (!mine(event)) return false;
      if (event.kind === 'forum') return seesForum(event);
      if (event.kind === 'chat' && chat!.bridge.linked.place(event.channelId)?.kind !== 'linked') {
        return sees(event, event.channelId);
      }
      return true;
    };
    const from = after(c);
    return s.hub.open(c, ctx.token, alive, {
      accepts,
      direct: async (event) => {
        if (linkedDiscord(event)) {
          await alive();
          return [];
        }
        // Before `mine`: an event of a forum unlinked while it waited no longer goes out, and it must not keep the next
        // ones of that forum out after a new link.
        if (event.kind === 'forum') waiting.delete(event.forumId);
        if (!mine(event)) return [];
        if (event.kind === 'notice') {
          // The bell of this person: the row as the notifications route gives it, read by identity.
          const n = await s.notifications.get(me, event.notificationId);
          return n === null ? [] : [{ event: 'notification', data: JSON.stringify(n) }];
        }
        if (event.kind === 'forum') {
          // The id of the forum only: the page reads what changed.
          return [
            { event: 'forum', data: JSON.stringify({ forumId: event.forumId } satisfies ForumEventData) },
          ];
        }
        return chat !== null ? chat.stream.messagesFor(event, viewer) : [];
      },
      ...(from !== null && chat !== null && { replay: () => chat.stream.replay(viewer, visible, from) }),
    });
  });
}
