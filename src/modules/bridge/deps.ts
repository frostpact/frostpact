import type { AllianceRoleRef } from '../../core/actor.ts';
import type { AuditLog } from '../../core/audit.ts';
import type { Db } from '../../core/db/client.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { LiveBus } from '../../core/live.ts';
import type { Logger } from '../../core/logger.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import type { MemberRepo } from '../members/memberRepo.ts';

/** The info of deriveKey for the sealed tokens of the webhooks. */
export const WEBHOOK_KEY_INFO = 'bridge-webhook';

/** Everything the bridge uses; the module, the integration tests and the end-to-end server build it. */
export interface BridgeDeps {
  db: Db;
  logger: Logger;
  gateway: () => GuildGateway;
  identities: IdentityRepo;
  members: MemberRepo;
  allianceRoles: () => Promise<AllianceRoleRef[]>;
  audit: AuditLog;
  live: LiveBus;
  scheduler: Scheduler;
  guildId: string;
  /** BRAND_NAME: the name of the webhooks and of the notes about them. */
  brand: string;
  /** deriveKey(DISCORD_CLIENT_SECRET, 'bridge-webhook'). */
  webhookKey: Buffer;
  /** PORTAL_MEDIA_DIR: uploads/ and cache/. */
  mediaDir: string;
  /** PORTAL_MEDIA_CACHE_MB in bytes. */
  mediaCacheBytes: number;
  /** The avatar of the webhooks; null: the default of Discord. */
  avatar: () => Promise<Uint8Array | null>;
  /** The download of the media from Discord; the tests give a fake CDN. */
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
}
