import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  serial,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { ChatAttachment, ChatEmbed, ChatReaction } from '../gateway/types.ts';
import type { IdentityId } from '../identity/types.ts';

const tz = (name: string) => timestamp(name, { withTimezone: true });

/** The languages of the portal (PortalLanguage): the columns that keep one, and their checks (NULL passes). */
const PORTAL_LANGUAGES = ['en', 'ru', 'tr', 'zh-CN', 'de', 'fr', 'es', 'pt-BR', 'it'] as const;
const portalLanguageIn = (column: AnyPgColumn) =>
  sql`${column} in (${sql.raw(PORTAL_LANGUAGES.map((l) => `'${l}'`).join(', '))})`;

/** Every person the bot knows: Discord users and, from the portal, players without Discord. */
export const identities = pgTable('identities', {
  id: uuid('id').primaryKey().defaultRandom().$type<IdentityId>(),
  /** The snowflake, when the person has Discord. */
  discordUserId: text('discord_user_id').unique(),
  createdAt: tz('created_at').notNull().defaultNow(),
  /** Delete my data: the row stays as a bare uuid so the audit log keeps working. */
  erasedAt: tz('erased_at'),
});

export const alliances = pgTable('alliances', {
  id: serial('id').primaryKey(),
  tag: text('tag').notNull().unique(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['main', 'sister', 'academy'] }).notNull(),
  kid: integer('kid').notNull(),
  status: text('status', { enum: ['active', 'archived'] })
    .notNull()
    .default('active'),
  createdAt: tz('created_at').notNull().defaultNow(),
});

export const managedObjects = pgTable(
  'managed_objects',
  {
    id: serial('id').primaryKey(),
    kind: text('kind', { enum: ['role', 'category', 'channel', 'panel'] }).notNull(),
    key: text('key').notNull(),
    allianceId: integer('alliance_id').references(() => alliances.id),
    discordId: text('discord_id').notNull(),
    channelId: text('channel_id'),
  },
  (t) => [unique('managed_objects_ref').on(t.kind, t.key, t.allianceId).nullsNotDistinct()],
);

export const tempChannels = pgTable('temp_channels', {
  channelId: text('channel_id').primaryKey(),
  allianceId: integer('alliance_id').references(() => alliances.id),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => identities.id)
    .$type<IdentityId>(),
  expiresAt: tz('expires_at').notNull(),
  warned: boolean('warned').notNull().default(false),
});

export interface DonationLink {
  label: string;
  url: string;
}

export const donationsPanel = pgTable('donations_panel', {
  id: integer('id').primaryKey().default(1),
  description: text('description').notNull().default(''),
  monthlyCosts: text('monthly_costs').notNull().default(''),
  links: jsonb('links').$type<DonationLink[]>().notNull().default([]),
  /** Monthly goal of the donations announcements; null: no goal. Set together with goalCurrency. */
  monthlyGoal: numeric('monthly_goal', { precision: 12, scale: 2 }),
  goalCurrency: text('goal_currency'),
  /** Price of one coffee on the Ko-fi page, in the goal currency; null: announcements do not count coffees. */
  coffeePrice: numeric('coffee_price', { precision: 8, scale: 2 }),
  updatedBy: uuid('updated_by')
    .references(() => identities.id)
    .$type<IdentityId>(),
  updatedAt: tz('updated_at'),
});

/** Ko-fi payments: name and message only when the donor made them public, never the email. */
export const donations = pgTable(
  'donations',
  {
    id: serial('id').primaryKey(),
    messageId: text('message_id').notNull().unique(),
    kofiTransactionId: text('kofi_transaction_id').notNull(),
    type: text('type').notNull(),
    isPublic: boolean('is_public').notNull(),
    fromName: text('from_name'),
    message: text('message'),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    currency: text('currency').notNull(),
    tierName: text('tier_name'),
    isSubscriptionPayment: boolean('is_subscription_payment').notNull().default(false),
    isFirstSubscriptionPayment: boolean('is_first_subscription_payment').notNull().default(false),
    isTest: boolean('is_test').notNull().default(false),
    kofiAt: tz('kofi_at').notNull(),
    receivedAt: tz('received_at').notNull().defaultNow(),
    announcedAt: tz('announced_at'),
    discordMessageId: text('discord_message_id'),
  },
  (t) => [
    index('donations_kofi_at').on(t.kofiAt),
    check('donations_amount_not_negative', sql`${t.amount} >= 0`),
  ],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    actorId: uuid('actor_id')
      .references(() => identities.id)
      .$type<IdentityId>(),
    action: text('action').notNull(),
    target: text('target').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    at: tz('at').notNull().defaultNow(),
    /**
     * The alliance the row is about: what R4 and R5 see in Activity. Null for the rows
     * of the whole server and for every row written before the migration 0011 (no backfill): only Admins see them.
     */
    allianceId: integer('alliance_id').references(() => alliances.id),
  },
  (t) => [
    // The panel's recent activity and the member.left of the last 14 days.
    // NULLS FIRST is what Postgres means by DESC: `order by at desc, id desc` reads the index as it is.
    index('audit_log_at').on(t.at.desc().nullsFirst(), t.id.desc().nullsFirst()),
    // The activity on a member's page.
    index('audit_log_target_at').on(t.target, t.at.desc().nullsFirst()),
    // The Activity of an R4/R5, a page at a time from a cursor (at, id).
    index('audit_log_alliance_at').on(t.allianceId, t.at.desc().nullsFirst(), t.id.desc().nullsFirst()),
  ],
);

export const jobs = pgTable(
  'jobs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    type: text('type').notNull(),
    runAt: tz('run_at').notNull(),
    payload: jsonb('payload').$type<unknown>().notNull().default({}),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    lastError: text('last_error'),
    lockedAt: tz('locked_at'),
    doneAt: tz('done_at'),
    failed: boolean('failed').notNull().default(false),
    dedupeKey: text('dedupe_key'),
  },
  (t) => [
    uniqueIndex('jobs_dedupe_pending')
      .on(t.dedupeKey)
      .where(sql`done_at is null`),
    index('jobs_due')
      .on(t.runAt)
      .where(sql`done_at is null`),
  ],
);

export const members = pgTable('members', {
  identityId: uuid('identity_id')
    .primaryKey()
    .references(() => identities.id)
    .$type<IdentityId>(),
  allianceId: integer('alliance_id')
    .notNull()
    .references(() => alliances.id),
  rank: text('rank', { enum: ['R1', 'R2', 'R3', 'R4', 'R5'] })
    .notNull()
    .default('R1'),
  status: text('status', { enum: ['pending', 'approved', 'rejected', 'left'] }).notNull(),
  reviewMessageId: text('review_message_id'),
  requestedAt: tz('requested_at').notNull().defaultNow(),
  approvedBy: uuid('approved_by')
    .references(() => identities.id)
    .$type<IdentityId>(),
  approvedAt: tz('approved_at'),
  rejectedReason: text('rejected_reason'),
  rejectedAt: tz('rejected_at'),
  previouslyApproved: boolean('previously_approved').notNull().default(false),
});

export const playerAccounts = pgTable(
  'player_accounts',
  {
    fid: text('fid').primaryKey(),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => members.identityId, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    kind: text('kind', { enum: ['main', 'farm'] }).notNull(),
    nickname: text('nickname').notNull(),
    furnaceLevel: integer('furnace_level'),
    kid: integer('kid'),
    dataSource: text('data_source', { enum: ['whiteoutstats', 'manual'] }).notNull(),
    ingameAllianceTag: text('ingame_alliance_tag'),
    ingameRank: text('ingame_rank'),
    allianceMismatchDays: integer('alliance_mismatch_days').notNull().default(0),
    lastSyncedAt: tz('last_synced_at'),
    /**
     * Automatic gift codes: the bot turns them on for a new request, a farm takes the setting of the main account,
     * the owner turns them off. The column default stays false (migration 0005 turned them off for everyone).
     */
    giftcodesEnabled: boolean('giftcodes_enabled').notNull().default(false),
  },
  (t) => [
    uniqueIndex('player_accounts_one_main')
      .on(t.identityId)
      .where(sql`kind = 'main'`),
    index('player_accounts_owner').on(t.identityId),
  ],
);

/** State of multi-step forms. */
export const interactionSessions = pgTable(
  'interaction_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    discordUserId: text('discord_user_id').notNull(),
    kind: text('kind').notNull(),
    data: jsonb('data').$type<unknown>().notNull().default({}),
    expiresAt: tz('expires_at').notNull(),
  },
  (t) => [index('interaction_sessions_expiry').on(t.expiresAt)],
);

/** An event series. alliance_id NULL = state event, posted in the common #events channel. */
export const events = pgTable('events', {
  id: serial('id').primaryKey(),
  allianceId: integer('alliance_id').references(() => alliances.id),
  presetKey: text('preset_key'),
  name: text('name').notNull(),
  emoji: text('emoji').notNull().default('📅'),
  recurrenceKind: text('recurrence_kind', { enum: ['once', 'every_n_days', 'weekly'] }).notNull(),
  anchorAt: tz('anchor_at').notNull(),
  intervalDays: integer('interval_days'),
  /** 0 = Sunday … 6 = Saturday (UTC), only for weekly events. */
  weekdays: integer('weekdays').array(),
  durationMinutes: integer('duration_minutes').notNull(),
  reminderOffsetsMin: integer('reminder_offsets_min').array().notNull(),
  postAheadHours: integer('post_ahead_hours').notNull().default(24),
  mentionRole: boolean('mention_role').notNull(),
  /** NULL = no answer buttons. */
  rsvpOptions: text('rsvp_options').array(),
  channelId: text('channel_id').notNull(),
  status: text('status', { enum: ['active', 'paused'] })
    .notNull()
    .default('active'),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => identities.id)
    .$type<IdentityId>(),
  createdAt: tz('created_at').notNull().defaultNow(),
});

export const eventOccurrences = pgTable(
  'event_occurrences',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    startsAt: tz('starts_at').notNull(),
    messageId: text('message_id'),
    reminderMessageIds: text('reminder_message_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    status: text('status', { enum: ['scheduled', 'posted', 'skipped', 'done'] })
      .notNull()
      .default('scheduled'),
    /**
     * The answers of the announcement as it was posted: a later edit of the event changes
     * the next announcements only. NULL until the occurrence is announced.
     */
    rsvpOptions: text('rsvp_options').array(),
  },
  (t) => [
    unique('event_occurrences_start').on(t.eventId, t.startsAt),
    // The chat finds the announcement of a message by its id.
    index('event_occurrences_message').on(t.messageId),
  ],
);

export const eventRsvps = pgTable(
  'event_rsvps',
  {
    occurrenceId: integer('occurrence_id')
      .notNull()
      .references(() => eventOccurrences.id, { onDelete: 'cascade' }),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id)
      .$type<IdentityId>(),
    option: text('option').notNull(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.occurrenceId, t.identityId] })],
);

/**
 * Who the staff marked present or absent at an ended occurrence. The marks go with the
 * registration of the member (Delete my data, /unregister) and with the occurrence.
 */
export const eventAttendance = pgTable(
  'event_attendance',
  {
    occurrenceId: integer('occurrence_id')
      .notNull()
      .references(() => eventOccurrences.id, { onDelete: 'cascade' }),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => members.identityId, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    present: boolean('present').notNull(),
    markedBy: uuid('marked_by')
      .notNull()
      .references(() => identities.id)
      .$type<IdentityId>(),
    markedAt: tz('marked_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.occurrenceId, t.identityId] }),
    index('event_attendance_member').on(t.identityId),
  ],
);

/** A support ticket. The number shown on Discord is the id: ticket-0042-support. */
export const tickets = pgTable(
  'tickets',
  {
    id: serial('id').primaryKey(),
    type: text('type', { enum: ['application', 'support', 'diplomacy', 'report'] }).notNull(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => identities.id)
      .$type<IdentityId>(),
    /** The alliance whose staff handles it: the one applied to, or the author's for support. */
    allianceId: integer('alliance_id').references(() => alliances.id),
    /** Null only inside the transaction that creates the channel (TicketRepo.create). */
    channelId: text('channel_id'),
    /** The message with the form data and the buttons, updated on Claim. */
    cardMessageId: text('card_message_id'),
    /** closing: a Close is writing the transcript; back to open if that fails. */
    status: text('status', { enum: ['open', 'closing', 'closed'] })
      .notNull()
      .default('open'),
    claimedBy: uuid('claimed_by')
      .references(() => identities.id)
      .$type<IdentityId>(),
    formData: jsonb('form_data').$type<unknown>().notNull(),
    lastActivityAt: tz('last_activity_at').notNull(),
    createdAt: tz('created_at').notNull(),
    closedBy: uuid('closed_by')
      .references(() => identities.id)
      .$type<IdentityId>(),
    closedAt: tz('closed_at'),
    closeReason: text('close_reason'),
    transcriptMessageId: text('transcript_message_id'),
  },
  (t) => [
    uniqueIndex('tickets_one_open_per_type')
      .on(t.authorId, t.type)
      .where(sql`status <> 'closed'`),
    uniqueIndex('tickets_channel').on(t.channelId),
  ],
);

/** A suggestion: a post in the #suggestions forum, created by the bot. */
export const suggestions = pgTable(
  'suggestions',
  {
    id: serial('id').primaryKey(),
    /** The author's alliance at publication; null for an Admin without an alliance. */
    allianceId: integer('alliance_id').references(() => alliances.id),
    authorId: uuid('author_id')
      .notNull()
      .references(() => identities.id)
      .$type<IdentityId>(),
    anonymous: boolean('anonymous').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** The server name shown as "by …", saved at publication; null when anonymous. */
    authorName: text('author_name'),
    status: text('status', { enum: ['open', 'under_review', 'accepted', 'rejected', 'done'] })
      .notNull()
      .default('open'),
    statusReason: text('status_reason'),
    /** The forum post; null only inside the transaction that creates it (SuggestionRepo.create). */
    threadId: text('thread_id'),
    createdAt: tz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('suggestions_thread').on(t.threadId),
    index('suggestions_author_created').on(t.authorId, t.createdAt),
  ],
);

/** One vote per user and suggestion: +1 or -1. */
export const suggestionVotes = pgTable(
  'suggestion_votes',
  {
    suggestionId: integer('suggestion_id')
      .notNull()
      .references(() => suggestions.id, { onDelete: 'cascade' }),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id)
      .$type<IdentityId>(),
    value: smallint('value').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.suggestionId, t.identityId] }),
    check('suggestion_votes_value', sql`${t.value} in (-1, 1)`),
    index('suggestion_votes_user').on(t.identityId),
  ],
);

/**
 * A gift code, as typed or found. The same code in other letter case is another row only once the first
 * one is closed (invalid, expired, used up).
 */
export const giftCodes = pgTable(
  'gift_codes',
  {
    code: text('code').primaryKey(),
    source: text('source', { enum: ['manual', 'auto'] }).notNull(),
    /** Who added it by hand; null for the automatic source and after Delete my data. */
    addedBy: uuid('added_by')
      .references(() => identities.id)
      .$type<IdentityId>(),
    status: text('status', {
      enum: ['validating', 'active', 'completed', 'invalid', 'expired', 'used_up'],
    })
      .notNull()
      .default('validating'),
    firstSeenAt: tz('first_seen_at').notNull(),
    validatedAt: tz('validated_at'),
    /** The progress message in #gift-codes. */
    progressMessageId: text('progress_message_id'),
    /** Failed checks on the canary account while validating. */
    attempts: integer('attempts').notNull().default(0),
    /** While validating, the next check is not before this time. */
    nextAttemptAt: tz('next_attempt_at'),
  },
  (t) => [
    index('gift_codes_status').on(t.status, t.firstSeenAt),
    // A code that still takes requests is one code whatever the letter case: two adds of VAX5g254j and vax5G254J at
    // the same time cannot both insert (GiftCodeRepo.addCode). Keep the statuses equal to LIVE in giftCodeRepo.ts.
    uniqueIndex('gift_codes_live_lower')
      .on(sql`lower(${t.code})`)
      .where(sql`status in ('validating', 'active', 'completed')`),
  ],
);

/** One gift code for one game account. */
export const giftCodeRedemptions = pgTable(
  'gift_code_redemptions',
  {
    code: text('code')
      .notNull()
      .references(() => giftCodes.code, { onDelete: 'cascade' }),
    fid: text('fid')
      .notNull()
      .references(() => playerAccounts.fid, { onDelete: 'cascade' }),
    status: text('status', { enum: ['pending', 'success', 'already_claimed', 'failed', 'skipped'] })
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    /** A pending row is not tried again before this time. */
    nextAttemptAt: tz('next_attempt_at'),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.code, t.fid] }),
    index('gift_code_redemptions_fid').on(t.fid),
    // The redemptions of the month on the panel's overview.
    index('gift_code_redemptions_success_at')
      .on(t.updatedAt)
      .where(sql`status = 'success'`),
  ],
);

/** The state of the redemption queue: a single row (id 1), created on first use. */
export const giftCodeQueue = pgTable(
  'gift_code_queue',
  {
    id: integer('id').primaryKey().default(1),
    paused: boolean('paused').notNull().default(false),
    pausedReason: text('paused_reason'),
    pausedAt: tz('paused_at'),
    /** Unknown answers in a row: at 10 the queue pauses itself. */
    unknownStreak: integer('unknown_streak').notNull().default(0),
    /** Failed reads of the automatic code source in a row. */
    sourceFailures: integer('source_failures').notNull().default(0),
  },
  (t) => [check('gift_code_queue_one_row', sql`${t.id} = 1`)],
);

/**
 * The translation of a Discord message into one language, kept 30 days: asking again does not call the
 * model. `/translate` (free text) is never kept.
 */
export const translations = pgTable(
  'translations',
  {
    messageId: text('message_id').notNull(),
    /** The English name of the language, e.g. "Italian": the same for a flag and for a Discord locale. */
    targetLang: text('target_lang').notNull(),
    /** Who wrote the message: Delete my data removes the translations of their messages. */
    authorId: uuid('author_id')
      .notNull()
      .references(() => identities.id)
      .$type<IdentityId>(),
    /** SHA-256 of the text that was translated: an edited message is translated again. */
    sourceHash: text('source_hash').notNull(),
    /** The language the message is written in, as the model named it. */
    sourceLang: text('source_lang').notNull(),
    /** The message was already in the target language: `text` is empty. */
    alreadyInTarget: boolean('already_in_target').notNull().default(false),
    text: text('text').notNull(),
    createdAt: tz('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.targetLang] }),
    index('translations_created').on(t.createdAt),
    index('translations_author').on(t.authorId),
  ],
);

/** The features of the bot that call the model: the key of their settings, of their calls and of their spending. */
export const AI_FEATURES = ['translate', 'writing'] as const;
/** How a request to the model ended (`ai_calls.outcome`). */
export const AI_OUTCOMES = [
  'ok',
  'refused',
  'fallback',
  'truncated',
  'invalid',
  'budget',
  'rate_limited',
  'error',
] as const;
const textIn = (column: AnyPgColumn, values: readonly string[]) =>
  sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(', '))})`;

/**
 * What the model cost in a month (UTC) for one feature, from the `usage` of each answer: the monthly budget of the
 * feature. The rows written before the feature column are the translations' (the migration sets them).
 */
export const aiUsage = pgTable(
  'ai_usage',
  {
    /** The first day of the month, e.g. 2026-12-01. */
    month: date('month', { mode: 'string' }).notNull(),
    feature: text('feature', { enum: AI_FEATURES }).notNull(),
    /** Every input token, the cached ones included. */
    inputTokens: bigint('input_tokens', { mode: 'number' }).notNull().default(0),
    outputTokens: bigint('output_tokens', { mode: 'number' }).notNull().default(0),
    /**
     * Six decimals: a translation is estimated (from the token prices, not measured) at about $0.0001, which
     * numeric(10,4) would round away.
     */
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull().default(0),
    /** When #bot-log was told that 80% of the budget is spent. */
    warnedAt: tz('warned_at'),
    /** When #bot-log was told that the budget is spent and the feature stopped. */
    exhaustedAt: tz('exhausted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.month, t.feature] }),
    check('ai_usage_feature', textIn(t.feature, AI_FEATURES)),
  ],
);

/**
 * The settings of a feature saved in the panel (Settings → AI). A null field is the value of the environment
 * (TRANSLATE_MODEL, TRANSLATE_EFFORT, TRANSLATE_MONTHLY_BUDGET_USD and TRANSLATE_USER_LIMIT_PER_HOUR for `translate`).
 */
export const aiSettings = pgTable(
  'ai_settings',
  {
    feature: text('feature', { enum: AI_FEATURES }).primaryKey(),
    /** An id of src/core/ai/models.ts; a model this version no longer lists falls back to the environment. */
    model: text('model'),
    effort: text('effort'),
    monthlyBudgetUsd: numeric('monthly_budget_usd', { precision: 12, scale: 6, mode: 'number' }),
    userLimitPerHour: integer('user_limit_per_hour'),
    /** The Admin who saved them last. */
    updatedBy: uuid('updated_by')
      .references(() => identities.id)
      .$type<IdentityId>(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [check('ai_settings_feature', textIn(t.feature, AI_FEATURES))],
);

/**
 * One row per request of a feature to the model, per translation served from the cache of the translations and per
 * request stopped by the budget or the hourly limit; kept 13 months (the daily job ai.purge_calls). The cost is
 * estimated from the token prices of src/core/ai/models.ts.
 */
export const aiCalls = pgTable(
  'ai_calls',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: tz('at').notNull(),
    feature: text('feature', { enum: AI_FEATURES }).notNull(),
    /** The model the settings asked for. */
    model: text('model').notNull(),
    /** The model that answered when another one did (a server-side fallback); null otherwise. */
    servedModel: text('served_model'),
    effort: text('effort').notNull(),
    /** Who asked; null after Delete my data. */
    identityId: uuid('identity_id')
      .references(() => identities.id, { onDelete: 'set null' })
      .$type<IdentityId>(),
    outcome: text('outcome', { enum: AI_OUTCOMES }).notNull(),
    /** The input neither read from nor written to the prompt cache, as the API counts it. */
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull().default(0),
    /** From the request to the answer or the failure; null when no request was made. */
    durationMs: integer('duration_ms'),
    /** What the feature adds: the languages and the cache of a translation, the origin and the draft of the writing. */
    details: jsonb('details').$type<Record<string, string | number | boolean | null>>().notNull().default({}),
  },
  (t) => [
    index('ai_calls_at').on(t.at),
    index('ai_calls_feature_at').on(t.feature, t.at),
    index('ai_calls_identity').on(t.identityId),
    check('ai_calls_feature', textIn(t.feature, AI_FEATURES)),
    check('ai_calls_outcome', textIn(t.outcome, AI_OUTCOMES)),
  ],
);

export const WRITING_KINDS = ['create', 'update'] as const;
export const WRITING_ORIGINS = ['portal', 'draft'] as const;

/** What a draft of the writing help holds: the answer of the model, checked, for 24 hours. */
export interface WritingDraftPayload {
  /** A language code of the portal (en, it, pt-BR…). */
  language: string;
  title: string | null;
  tagIds: string[];
  messages: string[];
  changes: string[];
  questions: string[];
  /** An update: the messages of the post the model was given (row ids of bridge_messages and texts), which Save checks again. */
  current: { id: string; content: string }[] | null;
}

/**
 * The drafts of the writing help (the portal and /draft), one per answer of the model: the person who asked opens it
 * for 24 hours (the hourly job writing.purge_drafts), and its post when it was published. The text of the notes is
 * never kept, only the draft.
 */
export const writingDrafts = pgTable(
  'writing_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    kind: text('kind', { enum: WRITING_KINDS }).notNull(),
    origin: text('origin', { enum: WRITING_ORIGINS }).notNull(),
    /** The forum (or media channel) of the post. */
    forumId: text('forum_id').notNull(),
    /** An update: the post. */
    postId: text('post_id'),
    payload: jsonb('payload').$type<WritingDraftPayload>().notNull(),
    /** The row of ai_calls of the answer; null once that row is purged (13 months). */
    callId: bigint('call_id', { mode: 'number' }).references(() => aiCalls.id, { onDelete: 'set null' }),
    createdAt: tz('created_at').notNull().defaultNow(),
    expiresAt: tz('expires_at').notNull(),
    /** The post made or saved from this draft. */
    publishedPostId: text('published_post_id'),
  },
  (t) => [
    index('writing_drafts_expires').on(t.expiresAt),
    index('writing_drafts_identity').on(t.identityId),
    check('writing_drafts_kind', textIn(t.kind, WRITING_KINDS)),
    check('writing_drafts_origin', textIn(t.origin, WRITING_ORIGINS)),
  ],
);

/** One row per call to the model, for the hourly limit of each user; the daily cleanup removes the old ones. */
export const translationRequests = pgTable(
  'translation_requests',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id)
      .$type<IdentityId>(),
    at: tz('at').notNull(),
  },
  (t) => [index('translation_requests_user_at').on(t.identityId, t.at)],
);

/** A public translation (flag reaction) on show: one per message and language, until it is deleted. */
export const translationReplies = pgTable(
  'translation_replies',
  {
    messageId: text('message_id').notNull(),
    targetLang: text('target_lang').notNull(),
    channelId: text('channel_id').notNull(),
    /** The reply of the bot; null while it is being written. */
    replyId: text('reply_id'),
    createdAt: tz('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.targetLang] })],
);

/**
 * Sessions of the web areas: only the SHA-256 of the token is stored. `area` and
 * `subject_kind` keep the table ready for the portal (`portal`, `portal_member`) without a migration.
 */
export const webSessions = pgTable(
  'web_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    area: text('area', { enum: ['admin', 'portal'] }).notNull(),
    subjectKind: text('subject_kind', { enum: ['discord', 'portal_member'] }).notNull(),
    subjectId: text('subject_id').notNull(),
    createdAt: tz('created_at').notNull().defaultNow(),
    lastSeenAt: tz('last_seen_at').notNull(),
    expiresAt: tz('expires_at').notNull(),
    /** A coarse label of the browser ("Chrome · Android") for the devices of the portal. */
    device: text('device'),
  },
  (t) => [
    index('web_sessions_subject').on(t.area, t.subjectKind, t.subjectId),
    index('web_sessions_expiry').on(t.expiresAt),
  ],
);

/**
 * Personal sign-in links of the portal: only the SHA-256 of the code; 7 days, one use.
 * It also holds the 60-second hand-off to the staff panel (`purpose = 'staff'`).
 */
export const loginLinks = pgTable(
  'login_links',
  {
    tokenHash: text('token_hash').primaryKey(),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' }),
    // 'portal': the personal link; 'staff': the hand-off to the panel.
    purpose: text('purpose', { enum: ['portal', 'staff'] }).notNull(),
    createdBy: uuid('created_by').references(() => identities.id),
    createdAt: tz('created_at').notNull().defaultNow(),
    expiresAt: tz('expires_at').notNull(),
    usedAt: tz('used_at'),
  },
  (t) => [index('login_links_identity').on(t.identityId)],
);

/** A Discord account that asks to be a member of the portal: one per person, 24 hours. */
export const identityLinkRequests = pgTable('identity_link_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  identityId: uuid('identity_id')
    .notNull()
    .unique()
    .references(() => identities.id, { onDelete: 'cascade' }),
  discordUserId: text('discord_user_id').notNull(),
  createdAt: tz('created_at').notNull().defaultNow(),
  expiresAt: tz('expires_at').notNull(),
});

/** The choices of a person in the portal: the language and the pushes of each type. */
export const portalPrefs = pgTable(
  'portal_prefs',
  {
    identityId: uuid('identity_id')
      .primaryKey()
      .references(() => identities.id, { onDelete: 'cascade' }),
    /** Null: the person never chose, the browser decides (a row may exist for the pushes only). */
    language: text('language', { enum: PORTAL_LANGUAGES }),
    pushMention: boolean('push_mention').notNull().default(true),
    pushEvent: boolean('push_event').notNull().default(true),
    // The pushes of the tickets: the choice of the person.
    pushTicket: boolean('push_ticket').notNull().default(true),
    pushStaff: boolean('push_staff').notNull().default(false),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  // Written by hand in the 0013, declared here from the 0020 on.
  (t) => [check('portal_prefs_language', portalLanguageIn(t.language))],
);

/** The places of the portal: the channels an Admin links ('linked'), the tickets, the threads of #suggestions, the forums. */
export const portalChannels = pgTable(
  'portal_channels',
  {
    channelId: text('channel_id').primaryKey(),
    // The bridge links the channels of the tickets and the threads of #suggestions; an Admin links forums (0022).
    kind: text('kind', { enum: ['linked', 'ticket', 'suggestion', 'forum'] }).notNull(),
    /** The forum of a thread (a post of #suggestions or of a linked forum); null for a channel and for a forum. */
    parentId: text('parent_id'),
    webhookId: text('webhook_id').notNull(),
    /** Sealed with AES-256-GCM (src/core/secretBox.ts): never in a log, the audit or an answer. */
    webhookTokenEnc: text('webhook_token_enc').notNull(),
    linkedBy: uuid('linked_by')
      .references(() => identities.id)
      .$type<IdentityId>(),
    linkedAt: tz('linked_at').notNull().defaultNow(),
    /** The newest Discord message saved: the catch-up after a restart reads from here. */
    lastMessageId: text('last_message_id'),
  },
  (t) => [
    check('portal_channels_kind', sql`${t.kind} in ('linked', 'ticket', 'suggestion', 'forum')`),
    // The posts of a forum: its unlink, its counts and the renewal of its webhook read them by parent (0022).
    index('portal_channels_parent').on(t.parentId),
  ],
);

/**
 * The posts of the forums an Admin linked (0022): each one is also a place of portal_channels (kind 'forum', its forum
 * as parent), which this row follows. Title and state as Discord has them; the last activity is not kept, it is the
 * newest message saved of the post.
 */
export const forumPosts = pgTable(
  'forum_posts',
  {
    threadId: text('thread_id')
      .primaryKey()
      .references(() => portalChannels.channelId, { onDelete: 'cascade' }),
    forumId: text('forum_id').notNull(),
    /** The name of the thread. */
    title: text('title').notNull(),
    /** Who made the post on Discord; null for a post of the portal, whose author is the webhook. */
    ownerDiscordId: text('owner_discord_id'),
    /** The person of the post: who made it from the portal, or the identity of ownerDiscordId. */
    ownerIdentityId: uuid('owner_identity_id')
      .references(() => identities.id, { onDelete: 'set null' })
      .$type<IdentityId>(),
    createdAt: tz('created_at').notNull(),
    /** When Discord archived it; null while it is active. */
    archivedAt: tz('archived_at'),
    pinned: boolean('pinned').notNull().default(false),
    archived: boolean('archived').notNull().default(false),
    locked: boolean('locked').notNull().default(false),
    /** The ids of its tags; the names are read from the tags of the forum. */
    tagIds: text('tag_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** False while the portal has only its first message (archived when its forum was linked). */
    historyLoaded: boolean('history_loaded').notNull().default(false),
    /** The title and the first message, lower case and without accents (fold): what the search of a forum reads. */
    searchText: text('search_text').notNull().default(''),
  },
  (t) => [index('forum_posts_forum').on(t.forumId)],
);

/**
 * The messages of the linked channels. `id` is also the id of the events of the stream. A message
 * deleted on Discord or by the staff is deleted here, never marked.
 */
export const bridgeMessages = pgTable(
  'bridge_messages',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    channelId: text('channel_id')
      .notNull()
      .references(() => portalChannels.channelId, { onDelete: 'cascade' }),
    /** Null while a message of the portal is sending or failed. */
    discordMessageId: text('discord_message_id').unique(),
    /** The person of a message of the portal; for a message of Discord, the identity of its author if it has one. */
    authorIdentityId: uuid('author_identity_id')
      .references(() => identities.id)
      .$type<IdentityId>(),
    authorDiscordId: text('author_discord_id'),
    /** Only for a webhook that is not the portal's. */
    authorName: text('author_name'),
    viaPortal: boolean('via_portal').notNull().default(false),
    /** As Discord has it, without the reply line of the portal. */
    content: text('content').notNull().default(''),
    replyToId: bigint('reply_to_id', { mode: 'number' }).references((): AnyPgColumn => bridgeMessages.id, {
      onDelete: 'set null',
    }),
    embeds: jsonb('embeds').$type<ChatEmbed[]>().notNull().default([]),
    attachments: jsonb('attachments').$type<ChatAttachment[]>().notNull().default([]),
    reactions: jsonb('reactions').$type<ChatReaction[]>().notNull().default([]),
    /** Who the message mentions or answers: the evidence of a mention. */
    mentionedIdentityIds: uuid('mentioned_identity_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`)
      .$type<IdentityId[]>(),
    status: text('status', { enum: ['sent', 'sending', 'failed'] })
      .notNull()
      .default('sent'),
    createdAt: tz('created_at').notNull(),
    editedAt: tz('edited_at'),
    /** Forwarded on Discord: text, files and cards are those of the original message. */
    forwarded: boolean('forwarded').notNull().default(false),
  },
  (t) => [
    index('bridge_messages_channel').on(t.channelId, t.id.desc()),
    index('bridge_messages_portal_author')
      .on(t.authorIdentityId)
      .where(sql`${t.viaPortal}`),
    // The deletion of a message clears the replies to it: without this index each one read the whole table, and the
    // unlink of a big channel passed the limit of a statement (migration 0018). Same for the two below.
    index('bridge_messages_reply_to').on(t.replyToId),
    check('bridge_messages_status', sql`${t.status} in ('sent', 'sending', 'failed')`),
  ],
);

/** The last message a person read in a channel. */
export const portalReads = pgTable(
  'portal_reads',
  {
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    channelId: text('channel_id')
      .notNull()
      .references(() => portalChannels.channelId, { onDelete: 'cascade' }),
    lastReadId: bigint('last_read_id', { mode: 'number' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identityId, t.channelId] })],
);

/** The channels a person muted in the portal: no unread badge (and no push). */
export const portalChannelMutes = pgTable(
  'portal_channel_mutes',
  {
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    channelId: text('channel_id')
      .notNull()
      .references(() => portalChannels.channelId, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.identityId, t.channelId] })],
);

/**
 * Who follows a post of a linked forum (a push for every message) or a linked forum (a push for every new post). The
 * rows go with the place and with the person.
 */
export const portalFollows = pgTable(
  'portal_follows',
  {
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    channelId: text('channel_id')
      .notNull()
      .references(() => portalChannels.channelId, { onDelete: 'cascade' }),
    createdAt: tz('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.identityId, t.channelId] }),
    index('portal_follows_channel').on(t.channelId),
  ],
);

/** A person without Discord who cannot write until `until`. */
export const portalSilences = pgTable('portal_silences', {
  identityId: uuid('identity_id')
    .primaryKey()
    .references(() => identities.id, { onDelete: 'cascade' })
    .$type<IdentityId>(),
  until: tz('until').notNull(),
  by: uuid('by')
    .references(() => identities.id)
    .$type<IdentityId>(),
  reason: text('reason').notNull(),
  createdAt: tz('created_at').notNull().defaultNow(),
});

/** An image sent from the portal, without its metadata: an hour, or until its message is on Discord. */
export const portalUploads = pgTable(
  'portal_uploads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    mime: text('mime', { enum: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] }).notNull(),
    size: integer('size').notNull(),
    messageId: bigint('message_id', { mode: 'number' }).references(() => bridgeMessages.id, {
      onDelete: 'cascade',
    }),
    createdAt: tz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('portal_uploads_created').on(t.createdAt),
    index('portal_uploads_message').on(t.messageId),
    check('portal_uploads_mime', sql`${t.mime} in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')`),
  ],
);

/** A file of Discord kept on disk for the portal; the least used go first. */
export const mediaCache = pgTable(
  'media_cache',
  {
    /** `a:{bridgeMessageId}:{attachmentId}` or `e:{emojiId}`. */
    key: text('key').primaryKey(),
    /** The message of an attachment: deleting the message (or its channel) deletes the row. */
    bridgeMessageId: bigint('bridge_message_id', { mode: 'number' }).references(() => bridgeMessages.id, {
      onDelete: 'cascade',
    }),
    /** The name of the file under PORTAL_MEDIA_DIR/cache. */
    file: text('file').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    createdAt: tz('created_at').notNull().defaultNow(),
    lastUsedAt: tz('last_used_at').notNull(),
  },
  (t) => [
    index('media_cache_last_used').on(t.lastUsedAt),
    index('media_cache_message').on(t.bridgeMessageId),
  ],
);

/** The Web Push subscriptions of the browsers; signing out of a device deletes its own. */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    /** The session that made it (web_sessions.token_hash): its end, by any path, deletes the subscription. */
    sessionHash: text('session_hash')
      .notNull()
      .references(() => webSessions.tokenHash, { onDelete: 'cascade' }),
    /** Only hosts of the push services of the browsers. */
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    /** The language the portal showed when the pushes were turned on: used when the profile has none. */
    language: text('language', { enum: PORTAL_LANGUAGES }),
    createdAt: tz('created_at').notNull().defaultNow(),
    lastOkAt: tz('last_ok_at'),
    /** Failures in a row; at 5 the subscription goes. */
    failures: integer('failures').notNull().default(0),
  },
  (t) => [
    index('push_subscriptions_identity').on(t.identityId),
    index('push_subscriptions_session').on(t.sessionHash),
    check('push_subscriptions_language', portalLanguageIn(t.language)),
  ],
);

/** The personal calendar: only the SHA-256 of the token of the URL, one per person. */
export const calendarTokens = pgTable(
  'calendar_tokens',
  {
    identityId: uuid('identity_id')
      .primaryKey()
      .references(() => identities.id, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    tokenHash: text('token_hash').notNull().unique(),
    language: text('language', { enum: PORTAL_LANGUAGES }),
    createdAt: tz('created_at').notNull().defaultNow(),
  },
  (t) => [check('calendar_tokens_language', portalLanguageIn(t.language))],
);

/** The notifications of the portal; ticket_closed, ticket_added and suggestion_status come with the tickets and suggestions notices. */
export const PORTAL_NOTIFICATION_TYPES = [
  'approved',
  'rejected',
  'discord_linked',
  'silenced',
  'unsilenced',
  'ticket_closed',
  'ticket_added',
  'suggestion_status',
] as const;

/** What takes the place of a DM for a person without Discord, kept 30 days. */
export const portalNotifications = pgTable(
  'portal_notifications',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    type: text('type', { enum: PORTAL_NOTIFICATION_TYPES }).notNull(),
    /** The values of the placeholders of the text of the portal (api/types.ts, PortalNotification). */
    params: jsonb('params').$type<Record<string, string>>().notNull().default({}),
    createdAt: tz('created_at').notNull().defaultNow(),
    readAt: tz('read_at'),
  },
  (t) => [
    index('portal_notifications_identity').on(t.identityId, t.id.desc()),
    index('portal_notifications_created').on(t.createdAt),
    check(
      'portal_notifications_type',
      sql`${t.type} in ('approved', 'rejected', 'discord_linked', 'silenced', 'unsilenced', 'ticket_closed', 'ticket_added', 'suggestion_status')`,
    ),
  ],
);

/**
 * Who reaches a ticket besides its author and its staff: the author without Discord and
 * every person added with Add user. For a person without Discord this row is the access; for one with Discord the
 * access is the overwrite of the channel, and the row only feeds the list and the pushes of the portal.
 */
export const ticketParticipants = pgTable(
  'ticket_participants',
  {
    ticketId: integer('ticket_id')
      .notNull()
      .references(() => tickets.id, { onDelete: 'cascade' }),
    identityId: uuid('identity_id')
      .notNull()
      .references(() => identities.id, { onDelete: 'cascade' })
      .$type<IdentityId>(),
    /** Null: the author without Discord, written with the ticket. */
    addedBy: uuid('added_by')
      .references(() => identities.id, { onDelete: 'set null' })
      .$type<IdentityId>(),
    addedAt: tz('added_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.ticketId, t.identityId] }),
    index('ticket_participants_identity').on(t.identityId),
  ],
);

/** What a credit is spent on (src/core/credits/store.ts holds the price of each). */
export const CREDIT_ACTIONS = ['writing', 'writing_screenshot'] as const;

/**
 * The credits of this installation left to spend, as the platform last said (src/core/credits/store.ts). One row at
 * most, id 1; a missing row is a balance of 0.
 */
export const creditBalance = pgTable(
  'credit_balance',
  {
    id: integer('id').primaryKey().default(1),
    /** Credits available now: the platform's balance less the spends it has not accepted yet, less what is reserved. */
    balance: integer('balance').notNull().default(0),
    /** Credits taken by uses in progress (reserved, not yet committed or released); a sync keeps them out of the balance. */
    reserved: integer('reserved').notNull().default(0),
    /** When the platform last answered; null before the first answer. */
    syncedAt: tz('synced_at'),
  },
  (t) => [
    check('credit_balance_single', sql`${t.id} = 1`),
    check('credit_balance_not_negative', sql`${t.balance} >= 0`),
    check('credit_balance_reserved_not_negative', sql`${t.reserved} >= 0`),
  ],
);

/**
 * One row per successful use of credits, kept until the platform accepts it (sent_at). It holds no identity: the
 * platform sees only the id, the action, the credits and the time.
 */
export const creditSpends = pgTable(
  'credit_spends',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    at: tz('at').notNull(),
    action: text('action', { enum: CREDIT_ACTIONS }).notNull(),
    credits: integer('credits').notNull(),
    /** When the platform accepted it; null while it is still to send. */
    sentAt: tz('sent_at'),
  },
  (t) => [
    index('credit_spends_unsent')
      .on(t.at)
      .where(sql`${t.sentAt} is null`),
    check('credit_spends_action', textIn(t.action, CREDIT_ACTIONS)),
    check('credit_spends_credits', sql`${t.credits} > 0`),
  ],
);
