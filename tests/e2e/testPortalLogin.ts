import type { Hono } from 'hono';
import type { FakeGateway } from '../fakes/fakeGateway.ts';
import type { BridgeServices } from '../../src/modules/bridge/services.ts';
import { jpegWithGps } from '../fixtures/images.ts';
import { isRank, type Rank } from '../../src/core/permissions.ts';
import type { IdentityId } from '../../src/core/identity/types.ts';
import type { LoginMethod, OnSubject } from '../../src/modules/admin/auth/loginMethod.ts';
import { safePortalReturnTo } from '../../src/modules/portal/auth/returnTo.ts';
import type { PortalEnv } from '../../src/modules/portal/auth/session.ts';
import type { PortalLinkService } from '../../src/modules/portal/links.ts';
import type { PortalPush } from '../../src/modules/portal/api/types.ts';

/** What the personal link of a member of the seed needs: who finds them, who creates the link, and for whom. */
export interface PortalLinkTestDeps {
  /** The person of the seed with this nickname (a rejected member has no account left: the seed knows them). */
  identityOf: (nickname: string) => IdentityId | null;
  linkService: PortalLinkService;
  /** The staff member the links come from. */
  actor: () => Promise<IdentityId>;
  /** Makes the person with this Discord id an approved R5 member of ELM (the staff of a ticket is not one in the seed). */
  approveStaff: (discordId: string) => Promise<void>;
  /** Changes the rank of a member (the staff panel opens only for R4 and R5). */
  setRank: (identityId: IdentityId, rank: Rank) => Promise<void>;
}

/** What the routes of the chat need: the fake Discord, the services of the bridge and the channels of the seed by name. */
export interface ChatTestDeps {
  gw: FakeGateway;
  bridge: BridgeServices;
  channelOf: (name: string) => string | null;
}

/** What the push and announcement stories read back: the pushes of the fake sender and the card of an event on Discord. */
export interface AlertsTestDeps {
  pushes: () => { endpoint: string; payload: PortalPush }[];
  /** The fields of the announcement of the open occurrence of the event with this name; null when there is none. */
  announcement: (eventName: string) => Promise<{ name: string; value: string }[] | null>;
}

/** True when the bytes carry location: the text GPS anywhere, or an EXIF block whose first IFD points at a GPS IFD. */
export function hasGps(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes);
  if (text.includes('GPS')) return true;
  for (let at = text.indexOf('Exif\0\0'); at >= 0; at = text.indexOf('Exif\0\0', at + 1)) {
    const tiff = text.subarray(at + 6);
    if (tiff.length < 10) continue;
    const little = tiff[0] === 0x49;
    const u16 = (o: number) => (little ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
    const u32 = (o: number) => (little ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
    const first = u32(4);
    if (first + 2 > tiff.length) continue;
    const count = u16(first);
    for (let i = 0; i < count && first + 2 + i * 12 + 12 <= tiff.length; i++) {
      if (u16(first + 2 + i * 12) === 0x8825) return true;
    }
  }
  return false;
}

/**
 * The fake sign-in of the portal tests: GET /auth/test/login?discord={snowflake}&returnTo=, and, when the end-to-end
 * server gives it the parts, GET /auth/test/portal-link?nickname= (a personal link for the member of the seed with
 * that nickname, opened as the player would) and POST /auth/test/reset. It lives in tests/, which .dockerignore
 * keeps out of the image; createPortalModule never mounts it.
 */
export class TestPortalLogin implements LoginMethod<PortalEnv> {
  readonly id = 'test';
  private readonly reset: () => Promise<void>;
  private readonly links: PortalLinkTestDeps | null;
  private readonly chat: ChatTestDeps | null;
  private readonly alerts: AlertsTestDeps | null;

  constructor(
    reset: () => Promise<void> = async () => {},
    links: PortalLinkTestDeps | null = null,
    chat: ChatTestDeps | null = null,
    alerts: AlertsTestDeps | null = null,
  ) {
    this.reset = reset;
    this.links = links;
    this.chat = chat;
    this.alerts = alerts;
  }

  mount(app: Hono<PortalEnv>, onSubject: OnSubject): void {
    app.post('/auth/test/reset', async (c) => {
      await this.reset();
      return c.body(null, 204);
    });
    app.get('/auth/test/login', (c) => {
      const discord = c.req.query('discord') ?? '';
      if (!/^\d{17,20}$/.test(discord)) return c.text('not a Discord id', 400);
      return onSubject(c, { kind: 'discord', id: discord }, safePortalReturnTo(c.req.query('returnTo')));
    });
    this.mountChat(app);
    this.mountAlerts(app);
    const links = this.links;
    if (links === null) return;
    app.post('/auth/test/make-member', async (c) => {
      const discord = c.req.query('discord') ?? '';
      if (!/^\d{17,20}$/.test(discord)) return c.text('not a Discord id', 400);
      await links.approveStaff(discord);
      return c.body(null, 204);
    });
    app.post('/auth/test/set-rank', async (c) => {
      const nickname = c.req.query('nickname') ?? '';
      const rank = c.req.query('rank') ?? '';
      const identityId = links.identityOf(nickname);
      if (identityId === null || !isRank(rank)) return c.text('no such member or rank', 400);
      await links.setRank(identityId, rank);
      return c.body(null, 204);
    });
    app.get('/auth/test/portal-link', async (c) => {
      const nickname = c.req.query('nickname') ?? '';
      const identityId = links.identityOf(nickname);
      if (identityId === null) return c.text('no such member', 404);
      const { url } = await links.linkService.create(
        { identityId: await links.actor() },
        { id: identityId, discordUserId: null },
        null,
      );
      return c.redirect(new URL(url).pathname, 302);
    });
  }

  /** The pushes sent and the announcement of an event, only in the end-to-end server (production never mounts it). */
  private mountAlerts(app: Hono<PortalEnv>): void {
    const alerts = this.alerts;
    if (alerts === null) return;
    app.get('/auth/test/pushes', (c) => c.json(alerts.pushes()));
    app.get('/auth/test/announcement', async (c) => {
      const fields = await alerts.announcement(c.req.query('event') ?? '');
      return fields === null ? c.text('no such announcement', 404) : c.json(fields);
    });
  }

  /** The side of Discord of the chat stories, only in the end-to-end server (production never mounts it). */
  private mountChat(app: Hono<PortalEnv>): void {
    const chat = this.chat;
    if (chat === null) return;
    const channel = (name: string | undefined) => (name === undefined ? null : chat.channelOf(name));
    // A user of the seed writes in a channel of the fake server, and the inbox hears it as the gateway would tell it.
    app.post('/auth/test/discord-say', async (c) => {
      const body = (await c.req.json()) as {
        channel?: string;
        from?: string;
        content?: string;
        forwarded?: boolean;
      };
      const id = channel(body.channel);
      if (id === null || typeof body.from !== 'string' || typeof body.content !== 'string')
        return c.text('bad request', 400);
      const messageId = chat.gw.addChatMessage(
        id,
        body.from,
        body.content,
        body.forwarded === true ? { forwarded: true } : {},
      );
      await chat.bridge.inbox.created(chat.gw.chatOf(messageId));
      return c.json({ id: messageId });
    });
    // What the webhook of a channel posted, with the files and whether their bytes still say where the photo was taken.
    app.get('/auth/test/discord-sent', (c) => {
      const id = channel(c.req.query('channel'));
      if (id === null) return c.text('no such channel', 404);
      const sent = [...chat.gw.messages]
        .filter(([, m]) => m.channelId === id && m.webhookId !== undefined)
        .sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1))
        .map(([messageId, m]) => ({
          id: messageId,
          username: m.username ?? '',
          content: m.payload.content ?? '',
          files: (chat.gw.webhookFiles.get(messageId) ?? []).map((f) => ({
            name: f.name,
            size: f.data.byteLength,
            gps: hasGps(f.data),
          })),
        }));
      return c.json(sent);
    });
    // Every message of a channel or of a post on the fake Discord (the card of a ticket, the line of Add user).
    app.get('/auth/test/discord-messages', (c) => {
      const channelId = chat.channelOf(c.req.query('channel') ?? '');
      if (channelId === null) return c.json({ error: 'no such channel' }, 404);
      const messages = [...chat.gw.messages.values()]
        .filter((m) => m.channelId === channelId)
        .map((m) => {
          const embeds = (m.payload.embeds ?? []).map(
            (e) =>
              ('toJSON' in e ? e.toJSON() : e) as {
                title?: string;
                description?: string;
                fields?: { name: string; value: string }[];
              },
          );
          return {
            author: m.username ?? m.authorId,
            content: m.payload.content ?? '',
            // The card of a suggestion signs in its description ("by Anonymous member"): title and description too.
            embeds: embeds.map((d) => ({ title: d.title ?? null, description: d.description ?? null })),
            fields: embeds.flatMap((d) => (d.fields ?? []).map(({ name, value }) => ({ name, value }))),
          };
        });
      return c.json(messages);
    });
    app.post('/auth/test/webhook-fail', async (c) => {
      const body = (await c.req.json()) as { times?: number; delayMs?: number };
      chat.gw.failWebhookTimes = Number(body.times ?? 0);
      chat.gw.failWebhookDelayMs = Number(body.delayMs ?? 0);
      return c.body(null, 204);
    });
    app.get('/auth/test/gps.jpg', (c) =>
      c.body(Buffer.from(jpegWithGps({ trailingImage: true })), 200, { 'Content-Type': 'image/jpeg' }),
    );
  }
}
