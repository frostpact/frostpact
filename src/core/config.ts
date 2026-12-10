import { createECDH } from 'node:crypto';
import { z } from 'zod';
import {
  AI_MODEL_IDS,
  DEFAULT_TRANSLATE_EFFORT,
  DEFAULT_TRANSLATE_MODEL,
  DEFAULT_WRITING_EFFORT,
  DEFAULT_WRITING_MODEL,
  TRANSLATE_EFFORTS,
  WRITING_EFFORTS,
  type AiModelId,
  type Effort,
} from './ai/models.ts';
import { platformKey, type PlatformAuth } from './web/platformToken.ts';

const snowflake = z.string().regex(/^\d{17,20}$/, 'must be a Discord ID');
const emptyAsUnset = (v: unknown) => (v === '' ? undefined : v);
const optionalUrl = z.preprocess(emptyAsUnset, z.url().optional());

const PANEL_ADDRESS_RULE =
  'must be an origin like https://admin.example.org, or an origin and a path like https://example.org/panel (http only for localhost)';
const VAPID_PUBLIC_RULE = 'must be the public key of pnpm vapid:generate (base64url, 65 bytes)';
const VAPID_PRIVATE_RULE = 'must be the private key of pnpm vapid:generate (base64url, 32 bytes)';

/** The name of an installation that sets no BRAND_NAME. */
export const DEFAULT_BRAND_NAME = 'Frostpact';
const BRAND_NAME_MAX = 40;

/** Whether the private key gives the public one (names nothing of the values). */
function isKeyPair(publicKey: string, privateKey: string): boolean {
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    return ecdh.getPublicKey().equals(Buffer.from(publicKey, 'base64url'));
  } catch {
    return false;
  }
}

const isKey = (v: string, bytes: number) =>
  /^[A-Za-z0-9_-]+$/.test(v) && Buffer.from(v, 'base64url').length === bytes;

const PLATFORM_KEY_RULE =
  'must be one or two Ed25519 public keys (32 bytes in base64url) separated by a comma';

function isPlatformKey(value: string): boolean {
  if (!isKey(value, 32)) return false;
  try {
    platformKey(value);
    return true;
  } catch {
    return false;
  }
}

/** PLATFORM_PUBLIC_KEY: one key, or two separated by a comma (the current one and the next, during a rotation). */
function isPlatformKeys(value: string): boolean {
  const keys = value.split(',');
  return keys.length <= 2 && keys.every(isPlatformKey);
}

const PORTAL_ORIGIN_RULE = 'must be an origin like https://portal.example.org (http only for localhost)';
const PLATFORM_ORIGIN_RULE = 'must be an origin like https://platform.example.org (http only for localhost)';

/** A public address: an origin only (no path), https, or http for localhost while developing. */
function isPanelOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.origin !== value) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

/**
 * The public address of the panel: an origin, or an origin and a path of lowercase letters, digits and hyphens with no
 * slash at the end (https://example.org/s/abc), for a panel behind a proxy that serves it under that path.
 */
function isPanelAddress(value: string): boolean {
  const at = value.search(/(?<!\/)\/(?!\/)/);
  if (at === -1) return isPanelOrigin(value);
  return isPanelOrigin(value.slice(0, at)) && /^(\/[a-z0-9-]+)+$/.test(value.slice(at));
}

const schema = z
  .object({
    DISCORD_TOKEN: z.string().min(1),
    GUILD_ID: snowflake,
    ADMIN_ROLE_ID: snowflake,
    DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
    ENABLED_MODULES: z
      .string()
      .default('structure,members,events,tickets,suggestions,giftcodes,translate')
      .transform((s) =>
        s
          .split(',')
          .map((m) => m.trim())
          .filter((m) => m.length > 0),
      )
      .refine((mods) => mods.includes('structure'), 'must include "structure"'),
    // The name in the pages, the portal, the calendar and the webhooks of the chat. Discord refuses
    // a webhook whose name contains "discord" or "clyde": the chat names its webhooks "{brand} Portal".
    BRAND_NAME: z.preprocess(
      emptyAsUnset,
      z
        .string()
        .trim()
        .min(1, 'must not be blank')
        .max(BRAND_NAME_MAX, `must be at most ${BRAND_NAME_MAX} characters`)
        .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'must not contain control characters')
        .refine(
          (v) => !/discord|clyde/i.test(v),
          'must not contain "discord" or "clyde": Discord refuses them in the name of a webhook',
        )
        .default(DEFAULT_BRAND_NAME),
    ),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    GIT_SHA: z.string().min(1).default('dev'),
    CONFIG_DIR: z.string().min(1).default('config'),
    UPTIME_PUSH_URL: optionalUrl,
    WHITEOUTSTATS_API_KEY: z.preprocess(emptyAsUnset, z.string().min(1).optional()),
    MAX_FARM_ACCOUNTS: z.preprocess(emptyAsUnset, z.coerce.number().int().min(0).max(10).default(5)),
    GIFTCODE_CANARY_FID: z.preprocess(
      emptyAsUnset,
      z
        .string()
        .regex(/^\d{6,12}$/, 'must be a Player ID (6–12 digits)')
        .optional(),
    ),
    GIFTCODE_DELAY_MS: z.preprocess(
      emptyAsUnset,
      z.coerce.number().int().min(1000).max(60_000).default(2000),
    ),
    GIFTCODE_BACKFILL_DAYS: z.preprocess(emptyAsUnset, z.coerce.number().int().min(0).max(60).default(14)),
    GIFTCODE_SIGN_KEY: z.preprocess(emptyAsUnset, z.string().min(1).optional()),
    ANTHROPIC_API_KEY: z.preprocess(emptyAsUnset, z.string().min(1).optional()),
    TRANSLATE_MONTHLY_BUDGET_USD: z.preprocess(
      emptyAsUnset,
      z.coerce.number().positive().max(1000).default(20),
    ),
    TRANSLATE_USER_LIMIT_PER_HOUR: z.preprocess(
      emptyAsUnset,
      z.coerce.number().int().min(1).max(1000).default(30),
    ),
    TRANSLATE_MODEL: z.preprocess(emptyAsUnset, z.enum(AI_MODEL_IDS).default(DEFAULT_TRANSLATE_MODEL)),
    TRANSLATE_EFFORT: z.preprocess(emptyAsUnset, z.enum(TRANSLATE_EFFORTS).default(DEFAULT_TRANSLATE_EFFORT)),
    TRANSLATE_PUBLIC_TTL_MIN: z.preprocess(emptyAsUnset, z.coerce.number().int().min(1).max(60).default(10)),
    WRITING_MONTHLY_BUDGET_USD: z.preprocess(
      emptyAsUnset,
      z.coerce.number().positive().max(1000).default(10),
    ),
    WRITING_USER_LIMIT_PER_HOUR: z.preprocess(
      emptyAsUnset,
      z.coerce.number().int().min(1).max(1000).default(10),
    ),
    WRITING_MODEL: z.preprocess(emptyAsUnset, z.enum(AI_MODEL_IDS).default(DEFAULT_WRITING_MODEL)),
    WRITING_EFFORT: z.preprocess(emptyAsUnset, z.enum(WRITING_EFFORTS).default(DEFAULT_WRITING_EFFORT)),
    KOFI_VERIFICATION_TOKEN: z.preprocess(emptyAsUnset, z.string().min(1).optional()),
    HTTP_PORT: z.preprocess(emptyAsUnset, z.coerce.number().int().min(1).max(65535).default(8080)),
    DISCORD_CLIENT_SECRET: z.preprocess(emptyAsUnset, z.string().min(1).optional()),
    ADMIN_PUBLIC_URL: z.preprocess(
      emptyAsUnset,
      z.string().refine(isPanelAddress, PANEL_ADDRESS_RULE).optional(),
    ),
    ADMIN_PORT: z.preprocess(emptyAsUnset, z.coerce.number().int().min(1).max(65535).default(8081)),
    PORTAL_PUBLIC_URL: z.preprocess(
      emptyAsUnset,
      z.string().refine(isPanelOrigin, PORTAL_ORIGIN_RULE).optional(),
    ),
    PORTAL_PORT: z.preprocess(emptyAsUnset, z.coerce.number().int().min(1).max(65535).default(8082)),
    PLATFORM_PUBLIC_KEY: z.preprocess(
      emptyAsUnset,
      z.string().refine(isPlatformKeys, PLATFORM_KEY_RULE).optional(),
    ),
    PLATFORM_URL: z.preprocess(
      emptyAsUnset,
      z.string().refine(isPanelOrigin, PLATFORM_ORIGIN_RULE).optional(),
    ),
    /** A secret: the token of this installation at the platform (credits). Never in a message. */
    PLATFORM_TOKEN: z.preprocess(emptyAsUnset, z.string().min(16).optional()),
    MONITOR_PORT: z.preprocess(emptyAsUnset, z.coerce.number().int().min(1).max(65535).optional()),
    PORTAL_MEDIA_DIR: z.preprocess(
      emptyAsUnset,
      z
        .string()
        .refine((v) => v.startsWith('/'), 'must be an absolute path')
        .default('/var/cache/frostpact-media'),
    ),
    PORTAL_MEDIA_CACHE_MB: z.preprocess(
      emptyAsUnset,
      z.coerce.number().int().min(64).max(100_000).default(2048),
    ),
    PORTAL_OPEN: z.preprocess(
      emptyAsUnset,
      z
        .enum(['true', 'false'])
        .default('false')
        .transform((v) => v === 'true'),
    ),
    VAPID_PUBLIC_KEY: z.preprocess(
      emptyAsUnset,
      z
        .string()
        .refine((v) => isKey(v, 65) && Buffer.from(v, 'base64url')[0] === 4, VAPID_PUBLIC_RULE)
        .optional(),
    ),
    VAPID_PRIVATE_KEY: z.preprocess(
      emptyAsUnset,
      z
        .string()
        .refine((v) => isKey(v, 32), VAPID_PRIVATE_RULE)
        .optional(),
    ),
  })
  .superRefine((e, ctx) => {
    // The cookies of the panel are `__Host-` cookies (Path=/): on the origin of the portal every script of the
    // portal could drive the panel.
    if (
      e.ADMIN_PUBLIC_URL !== undefined &&
      e.PORTAL_PUBLIC_URL !== undefined &&
      new URL(e.ADMIN_PUBLIC_URL).origin === new URL(e.PORTAL_PUBLIC_URL).origin
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['ADMIN_PUBLIC_URL'],
        message: "the panel needs an origin of its own, not the portal's (PORTAL_PUBLIC_URL)",
      });
    }
    if ((e.PLATFORM_PUBLIC_KEY === undefined) !== (e.PLATFORM_URL === undefined)) {
      const missing = e.PLATFORM_PUBLIC_KEY === undefined ? 'PLATFORM_PUBLIC_KEY' : 'PLATFORM_URL';
      ctx.addIssue({
        code: 'custom',
        path: [missing],
        message: `is required with ${missing === 'PLATFORM_URL' ? 'PLATFORM_PUBLIC_KEY' : 'PLATFORM_URL'}`,
      });
    }
    if (e.PLATFORM_TOKEN !== undefined && e.PLATFORM_URL === undefined) {
      ctx.addIssue({ code: 'custom', path: ['PLATFORM_TOKEN'], message: 'needs PLATFORM_URL' });
    }
    if (
      e.VAPID_PUBLIC_KEY !== undefined &&
      e.VAPID_PRIVATE_KEY !== undefined &&
      !isKeyPair(e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['VAPID_PRIVATE_KEY'],
        message: 'does not match VAPID_PUBLIC_KEY: generate both with pnpm vapid:generate',
      });
    }
    if ((e.VAPID_PUBLIC_KEY === undefined) !== (e.VAPID_PRIVATE_KEY === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: [e.VAPID_PUBLIC_KEY === undefined ? 'VAPID_PUBLIC_KEY' : 'VAPID_PRIVATE_KEY'],
        message: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY go together',
      });
    }
    if (e.ENABLED_MODULES.includes('members') && e.WHITEOUTSTATS_API_KEY === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['WHITEOUTSTATS_API_KEY'],
        message: 'required when the members module is enabled',
      });
    }
    if (e.ENABLED_MODULES.includes('translate') && e.ANTHROPIC_API_KEY === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'required when the translate module is enabled',
      });
    }
    if (e.ENABLED_MODULES.includes('writing') && e.ANTHROPIC_API_KEY === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'required when the writing module is enabled',
      });
    }
    if (e.ENABLED_MODULES.includes('donations') && e.KOFI_VERIFICATION_TOKEN === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['KOFI_VERIFICATION_TOKEN'],
        message: 'required when the donations module is enabled',
      });
    }
    if (e.ENABLED_MODULES.includes('admin')) {
      for (const key of ['DISCORD_CLIENT_SECRET', 'ADMIN_PUBLIC_URL'] as const) {
        if (e[key] === undefined) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'required when the admin module is enabled' });
        }
      }
      if (e.ADMIN_PORT === e.HTTP_PORT) {
        ctx.addIssue({ code: 'custom', path: ['ADMIN_PORT'], message: 'must differ from HTTP_PORT' });
      }
    }
    if (e.ENABLED_MODULES.includes('bridge')) {
      if (!e.ENABLED_MODULES.includes('members')) {
        ctx.addIssue({
          code: 'custom',
          path: ['ENABLED_MODULES'],
          message: 'The bridge module needs the members module: add members to ENABLED_MODULES',
        });
      }
      if (e.DISCORD_CLIENT_SECRET === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['DISCORD_CLIENT_SECRET'],
          message: 'required when the bridge module is enabled',
        });
      }
    }
    if (e.ENABLED_MODULES.includes('portal')) {
      if (!e.ENABLED_MODULES.includes('admin')) {
        ctx.addIssue({
          code: 'custom',
          path: ['ENABLED_MODULES'],
          message: 'The portal module needs the admin module: add admin to ENABLED_MODULES',
        });
      }
      if (e.PORTAL_PUBLIC_URL === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['PORTAL_PUBLIC_URL'],
          message: 'is required with the portal module',
        });
      }
      if (e.DISCORD_CLIENT_SECRET === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['DISCORD_CLIENT_SECRET'],
          message: 'required when the portal module is enabled',
        });
      }
      if (e.PORTAL_PORT === e.HTTP_PORT || e.PORTAL_PORT === e.ADMIN_PORT) {
        ctx.addIssue({
          code: 'custom',
          path: ['PORTAL_PORT'],
          message: 'must differ from HTTP_PORT and ADMIN_PORT',
        });
      }
    }
    // An explicit MONITOR_PORT must differ from the ports of the listeners that run. Left unset, the default
    // (see monitorPortOf) never fails the start: the listener stays off when the default is taken.
    if (e.MONITOR_PORT !== undefined && takenByListener(e, e.MONITOR_PORT)) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONITOR_PORT'],
        message: 'must differ from HTTP_PORT, ADMIN_PORT and PORTAL_PORT',
      });
    }
  });

export const DEFAULT_MONITOR_PORT = 8083;

interface PortsInput {
  ENABLED_MODULES: readonly string[];
  HTTP_PORT: number;
  ADMIN_PORT: number;
  PORTAL_PORT: number;
}

/** True when a listener that runs (the webhooks one; the panel and the portal with their modules) uses the port. */
function takenByListener(e: PortsInput, port: number): boolean {
  return (
    port === e.HTTP_PORT ||
    (e.ENABLED_MODULES.includes('admin') && port === e.ADMIN_PORT) ||
    (e.ENABLED_MODULES.includes('portal') && port === e.PORTAL_PORT)
  );
}

/** The set port, else 8083; null (listener off) when it is unset and 8083 is used by another listener. */
function monitorPortOf(e: PortsInput & { MONITOR_PORT?: number | undefined }): number | null {
  if (e.MONITOR_PORT !== undefined) return e.MONITOR_PORT;
  return takenByListener(e, DEFAULT_MONITOR_PORT) ? null : DEFAULT_MONITOR_PORT;
}

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

export interface Config {
  discordToken: string;
  guildId: string;
  adminRoleId: string;
  databaseUrl: string;
  enabledModules: string[];
  /** BRAND_NAME: the name of the installation in the pages, the portal, the calendar and the webhooks. */
  brandName: string;
  logLevel: LogLevel;
  gitSha: string;
  configDir: string;
  uptimePushUrl: string | undefined;
  whiteoutStatsApiKey: string | undefined;
  maxFarmAccounts: number;
  /** The account a new gift code is tried on first; unset: the first account with gift codes on. */
  giftcodeCanaryFid: string | undefined;
  /** Pause between two redemption requests, plus a small random jitter. */
  giftcodeDelayMs: number;
  /** New accounts get the active codes up to this many days old. */
  giftcodeBackfillDays: number;
  /** GIFTCODE_SIGN_KEY: the key the official gift code page signs its form with; unset: new codes are only posted. */
  giftcodeSignKey: string | undefined;
  /** The key of the Anthropic API for translations and the writing help (secret): never logged or shown. */
  anthropicApiKey: string | undefined;
  /** Spending on translations allowed in a calendar month (UTC), in US dollars. */
  translateMonthlyBudgetUsd: number;
  /** Calls to the model one user can cause in an hour. */
  translateUserLimitPerHour: number;
  /** The model of the translations until an Admin picks another one in Settings → AI. */
  translateModel: AiModelId;
  /** How much the model thinks on a translation, until an Admin picks another effort in Settings → AI. */
  translateEffort: Effort;
  /** Minutes a public translation (flag reaction) stays before the bot deletes it. */
  translatePublicTtlMin: number;
  /** Spending on the writing help allowed in a calendar month (UTC), in US dollars. */
  writingMonthlyBudgetUsd: number;
  /** Drafts one person can ask for in an hour. */
  writingUserLimitPerHour: number;
  /** The model of the writing help until an Admin picks another one in Settings → AI. */
  writingModel: AiModelId;
  /** How much the model thinks on a draft, until an Admin picks another effort in Settings → AI. */
  writingEffort: Effort;
  /** The verification token of the Ko-fi webhook (secret): never logged or shown. */
  kofiVerificationToken: string | undefined;
  /** Port of the HTTP server inside the compose network (webhooks through the Cloudflare tunnel). */
  httpPort: number;
  /** The secret of the Discord application for the panel's sign-in (secret): never logged or shown. */
  discordClientSecret: string | undefined;
  /** The origin of the staff panel: OAuth redirect and the Origin check. */
  adminPublicUrl: string | undefined;
  /** Port of the panel's listener inside the compose network (the hostname of the panel in the tunnel). */
  adminPort: number;
  /** The origin of the members' portal: OAuth redirect, the Origin check and the base of the personal links. */
  portalPublicUrl: string | undefined;
  /** Port of the portal's listener inside the compose network (the hostname of the portal in the tunnel). */
  portalPort: number;
  /**
   * The platform that signs who signed in (docs/install.md, "Platform mode"), from PLATFORM_PUBLIC_KEY and PLATFORM_URL (and
   * PLATFORM_TOKEN, the credits);
   * null without them. The one place that decides the mode: the panel and the portal take it from here.
   */
  platform: PlatformAuth | null;
  /**
   * Port of the internal listener of /healthz and /metrics, for the compose network only (never published); null
   * when the listener is off because MONITOR_PORT is unset and 8083 is taken.
   */
  monitorPort: number | null;
  /** False: only the Admins use the portal, everyone else sees "The portal isn't open yet.". */
  portalOpen: boolean;
  /** Where the chat of the portal keeps uploads/ and cache/. */
  portalMediaDir: string;
  /** The size of the cache of Discord media, in MB; the least used files go first. */
  portalMediaCacheMb: number;
  /** The keys of the Web Push of the portal; null: the pushes are off. */
  vapid: { publicKey: string; privateKey: string } | null;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const details = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${details}`);
  }
  const e = result.data;
  return {
    discordToken: e.DISCORD_TOKEN,
    guildId: e.GUILD_ID,
    adminRoleId: e.ADMIN_ROLE_ID,
    databaseUrl: e.DATABASE_URL,
    enabledModules: e.ENABLED_MODULES,
    brandName: e.BRAND_NAME,
    logLevel: e.LOG_LEVEL,
    gitSha: e.GIT_SHA,
    configDir: e.CONFIG_DIR,
    uptimePushUrl: e.UPTIME_PUSH_URL,
    whiteoutStatsApiKey: e.WHITEOUTSTATS_API_KEY,
    maxFarmAccounts: e.MAX_FARM_ACCOUNTS,
    giftcodeCanaryFid: e.GIFTCODE_CANARY_FID,
    giftcodeDelayMs: e.GIFTCODE_DELAY_MS,
    giftcodeBackfillDays: e.GIFTCODE_BACKFILL_DAYS,
    giftcodeSignKey: e.GIFTCODE_SIGN_KEY,
    anthropicApiKey: e.ANTHROPIC_API_KEY,
    translateMonthlyBudgetUsd: e.TRANSLATE_MONTHLY_BUDGET_USD,
    translateUserLimitPerHour: e.TRANSLATE_USER_LIMIT_PER_HOUR,
    translateModel: e.TRANSLATE_MODEL,
    translateEffort: e.TRANSLATE_EFFORT,
    translatePublicTtlMin: e.TRANSLATE_PUBLIC_TTL_MIN,
    writingMonthlyBudgetUsd: e.WRITING_MONTHLY_BUDGET_USD,
    writingUserLimitPerHour: e.WRITING_USER_LIMIT_PER_HOUR,
    writingModel: e.WRITING_MODEL,
    writingEffort: e.WRITING_EFFORT,
    kofiVerificationToken: e.KOFI_VERIFICATION_TOKEN,
    httpPort: e.HTTP_PORT,
    discordClientSecret: e.DISCORD_CLIENT_SECRET,
    adminPublicUrl: e.ADMIN_PUBLIC_URL,
    adminPort: e.ADMIN_PORT,
    portalPublicUrl: e.PORTAL_PUBLIC_URL,
    portalPort: e.PORTAL_PORT,
    platform:
      e.PLATFORM_PUBLIC_KEY !== undefined && e.PLATFORM_URL !== undefined
        ? {
            publicKeys: e.PLATFORM_PUBLIC_KEY.split(',').map(platformKey),
            url: e.PLATFORM_URL,
            ...(e.PLATFORM_TOKEN !== undefined ? { token: e.PLATFORM_TOKEN } : {}),
          }
        : null,
    monitorPort: monitorPortOf(e),
    portalOpen: e.PORTAL_OPEN,
    portalMediaDir: e.PORTAL_MEDIA_DIR,
    portalMediaCacheMb: e.PORTAL_MEDIA_CACHE_MB,
    vapid:
      e.VAPID_PUBLIC_KEY && e.VAPID_PRIVATE_KEY
        ? { publicKey: e.VAPID_PUBLIC_KEY, privateKey: e.VAPID_PRIVATE_KEY }
        : null,
  };
}

/** Automatic gift code redemption runs: the giftcodes module is on and GIFTCODE_SIGN_KEY is set. */
export function giftcodeRedeemOn(config: Pick<Config, 'enabledModules' | 'giftcodeSignKey'>): boolean {
  return config.enabledModules.includes('giftcodes') && config.giftcodeSignKey !== undefined;
}
