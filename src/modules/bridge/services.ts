import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { allianceRolesOf } from '../../core/actor.ts';
import type { ModuleContext } from '../../core/module.ts';
import { readBrandIcon } from '../../core/web/brandIcons.ts';
import type { Logger } from '../../core/logger.ts';
import { deriveKey } from '../../core/web/cookies.ts';
import { MemberRepo } from '../members/memberRepo.ts';
import { ChannelAccess } from './access.ts';
import { WEBHOOK_KEY_INFO, type BridgeDeps } from './deps.ts';
import { ForumPosting } from './posting.ts';
import { ForumSync } from './forumSync.ts';
import { BridgeInbox } from './inbox.ts';
import { LinkedChannels } from './linked.ts';
import { MediaCache } from './media.ts';
import { BridgeOutbox } from './outbox.ts';
import { ChannelLinks } from './links.ts';
import { BridgeRepo } from './repo.ts';
import { WebhookVault } from './vault.ts';
import { bridgeStrings } from './strings.ts';
import { UploadStore } from './uploads.ts';

export interface BridgeServices {
  deps: BridgeDeps;
  repo: BridgeRepo;
  access: ChannelAccess;
  linked: LinkedChannels;
  inbox: BridgeInbox;
  vault: WebhookVault;
  links: ChannelLinks;
  forumSync: ForumSync;
  outbox: BridgeOutbox;
  /** Creating, changing and deleting the posts of the linked forums. */
  posting: ForumPosting;
  media: MediaCache;
  uploads: UploadStore;
}

export function createBridgeServices(deps: BridgeDeps): BridgeServices {
  const repo = new BridgeRepo(deps.db);
  const linked = new LinkedChannels(repo);
  const access = new ChannelAccess({ gateway: deps.gateway, repo, linked });
  const vault = new WebhookVault(deps.webhookKey);
  const inbox = new BridgeInbox({
    repo,
    access,
    linked,
    identities: deps.identities,
    allianceRoles: deps.allianceRoles,
    gateway: deps.gateway,
    live: deps.live,
    audit: deps.audit,
    logger: deps.logger,
    now: deps.now,
    startedAt: deps.now(),
  });
  const uploads = new UploadStore(deps);
  const links = new ChannelLinks({ deps, repo, vault, inbox, linked });
  const forumSync = new ForumSync({ deps, repo, links, inbox, linked });
  const outbox = new BridgeOutbox({ deps, repo, vault, links, files: uploads });
  return {
    deps,
    repo,
    access,
    linked,
    inbox,
    vault,
    links,
    forumSync,
    outbox,
    posting: new ForumPosting({ deps, repo, links, outbox, uploads, forumSync }),
    media: new MediaCache(deps, repo),
    uploads,
  };
}

const built = new WeakMap<ModuleContext, BridgeServices>();

/**
 * The avatar of the webhooks: the 192 px icon of the brand folder, or the one of the build when the installation has
 * none; null when neither exists.
 */
export function webhookAvatar(brandDir: string, logger?: Logger): () => Promise<Uint8Array | null> {
  return async () => {
    const own = await readBrandIcon(brandDir, 'icon-192.png', logger);
    if (own) return new Uint8Array(own);
    return readFile(resolve('web/dist/portal/icon-192.png')).then(
      (b) => new Uint8Array(b),
      () => null,
    );
  };
}

/**
 * The services of the bridge, one set per process: the queues of the webhooks and the set of linked channels live in
 * memory, and the bridge, the portal and the panel must share them. Whichever module asks first builds
 * them, whatever the order of ENABLED_MODULES.
 */
export function bridgeServices(ctx: ModuleContext): BridgeServices {
  const known = built.get(ctx);
  if (known) return known;
  const secret = ctx.config.discordClientSecret;
  if (secret === undefined) throw new Error(bridgeStrings.needsSecret);
  const services = createBridgeServices({
    db: ctx.db,
    logger: ctx.logger,
    gateway: ctx.gateway,
    identities: ctx.identities,
    members: new MemberRepo(ctx.db),
    allianceRoles: async () => allianceRolesOf(await ctx.managed.list()),
    audit: ctx.audit,
    live: ctx.live,
    scheduler: ctx.scheduler,
    guildId: ctx.config.guildId,
    brand: ctx.config.brandName,
    webhookKey: deriveKey(secret, WEBHOOK_KEY_INFO),
    mediaDir: ctx.config.portalMediaDir,
    mediaCacheBytes: ctx.config.portalMediaCacheMb * 1024 * 1024,
    avatar: webhookAvatar(resolve(ctx.config.configDir, 'brand'), ctx.logger),
    fetch: globalThis.fetch,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => new Date(),
  });
  built.set(ctx, services);
  return services;
}
