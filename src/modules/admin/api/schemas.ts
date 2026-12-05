import { z } from 'zod';
import { GIFT_CODE_PATTERN } from '../../../adapters/giftCodes.ts';
import { AI_MODEL_IDS, EFFORTS } from '../../../core/ai/models.ts';
import { AI_FEATURES } from '../../../core/db/schema.ts';
import { asIdentityId, isIdentityId } from '../../../core/identity/types.ts';
import { adminStrings as s } from '../strings.ts';
import type {
  AddBody,
  AddCodeBody,
  AllianceBody,
  AddDetailsBody,
  AiSettingsBody,
  AiUsageQuery,
  AttendanceQuery,
  DiplomatBody,
  DonationSettingsBody,
  DonationsQuery,
  EventCreateBody,
  EventsQuery,
  EventUpdateBody,
  LogoutBody,
  MarkBody,
  MembersQuery,
  PauseQueueBody,
  RankBody,
  Recurrence,
  RejectBody,
  TransferBody,
} from './types.ts';

/** Alliances, events and occurrences are numbers sent as strings. */
export const idSchema = z.string().regex(/^\d{1,9}$/, s.notAValidId);
/**
 * The id of a person: the uuid of the identity, the id of a member with or without Discord, in any letter case; the routes get it in the canonical lower case.
 */
export const identityIdSchema = z.string().refine(isIdentityId, s.notAValidId).transform(asIdentityId);
export const snowflakeSchema = z.string().regex(/^\d{17,20}$/, s.notAUser);
export const rankSchema = z.enum(['R1', 'R2', 'R3', 'R4', 'R5']);

export const overviewQuery = z.object({ alliance: idSchema.optional() });

export const logoutBody = z
  .object({ everywhere: z.boolean().optional() })
  .strict() satisfies z.ZodType<LogoutBody>;

/** The answer of Discord on the callback: a code and the state, or an error. */
export const callbackQuery = z.union([
  z.object({ code: z.string().min(1).max(512), state: z.string().length(43) }),
  z.object({ error: z.string().min(1).max(64), state: z.string().max(64).optional() }),
]);

// The members, requests and Add member: the shapes only; the rules of the domain stay in the services.

export const membersQuery = z.object({
  alliance: idSchema.optional(),
  status: z.enum(['approved', 'pending', 'left', 'rejected', 'any']).default('approved'),
  q: z.string().max(64).optional(),
  filter: z
    .enum(['all', 'R1', 'R2', 'R3', 'R4', 'R5', 'attention', 'giftoff', 'farms', 'manual', 'returning'])
    .default('all'),
  sort: z.enum(['member', 'rank', 'furnace', 'attendance', 'joined']).default('rank'),
  dir: z.enum(['asc', 'desc']).default('desc'),
}) satisfies z.ZodType<MembersQuery>;

export const memberParam = z.object({ id: identityIdSchema });
export const emptyBody = z.object({}).strict();
export const rankBody = z.object({ rank: rankSchema }).strict() satisfies z.ZodType<RankBody>;
export const transferBody = z.object({ allianceId: idSchema }).strict() satisfies z.ZodType<TransferBody>;
export const diplomatBody = z.object({ on: z.boolean() }).strict() satisfies z.ZodType<DiplomatBody>;
/** Any user of the server, member or not, by the Discord id. */
export const diplomatParam = z.object({ userId: snowflakeSchema });
export const discordUsersQuery = z.object({ q: z.string().trim().min(2, s.typeTwo).max(32) });

export const addBody = z
  .object({
    userId: snowflakeSchema.nullable(),
    fid: z.string().max(32),
    rank: rankSchema,
    allianceId: idSchema.nullable(),
  })
  .strict() satisfies z.ZodType<AddBody>;
/** The Discord account of a member of the portal. */
export const discordLinkBody = z.object({ userId: snowflakeSchema }).strict();
/** The channel in the path and whether it is in the portal. */
// Digits only, not snowflakeSchema's 17-20: the ids of the fake server of the tests are short, and the gateway view decides.
export const portalChannelParam = z.object({ channelId: z.string().regex(/^\d{1,20}$/, s.notAValidId) });
export const portalChannelBody = z.object({ on: z.boolean() }).strict();
export const sessionParam = z.object({ sessionId: z.uuid(s.notAValidId) });
export const addDetailsBody = z
  .object({ nickname: z.string().max(64), furnace: z.string().max(16) })
  .strict() satisfies z.ZodType<AddDetailsBody>;

export const requestsQuery = z.object({ alliance: idSchema.optional() });
export const rejectBody = z.object({ reason: z.string().max(400) }).strict() satisfies z.ZodType<RejectBody>;

// The events and the attendance: the shapes only; the rules of an event stay in EventService (checkFields).

/** An ISO time with its zone (the web sends UTC). */
export const isoSchema = z.iso.datetime({ offset: true, error: s.notATime });
export const recurrenceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once') }).strict(),
  z.object({ kind: z.literal('every_n_days'), days: z.number().int() }).strict(),
  z.object({ kind: z.literal('weekly'), weekdays: z.array(z.number().int()).max(7) }).strict(),
]) satisfies z.ZodType<Recurrence>;

const eventFields = {
  name: z.string().max(64),
  emoji: z.string().max(16),
  durationMinutes: z.number().int(),
  reminderOffsets: z.array(z.number().int()).max(8),
  postAheadHours: z.number().int(),
  mentionRole: z.boolean(),
  rsvpOptions: z.array(z.string().max(120)).max(8),
};

export const eventsQuery = z.object({
  alliance: z.union([idSchema, z.literal('state')]).optional(),
  status: z.enum(['active', 'paused', 'all']).default('all'),
}) satisfies z.ZodType<EventsQuery>;
export const eventParam = z.object({ id: idSchema });
export const eventOccurrenceParam = z.object({ id: idSchema, occurrenceId: idSchema });
export const occurrencesQuery = z.object({
  before: isoSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const eventCreateBody = z
  .object({
    ...eventFields,
    allianceId: idSchema.nullable(),
    presetKey: z.string().max(30).nullable(),
    startsAt: isoSchema,
    recurrence: recurrenceSchema,
  })
  .strict() satisfies z.ZodType<EventCreateBody>;
export const eventUpdateBody = z
  .object({
    ...eventFields,
    schedule: z.object({ startsAt: isoSchema, recurrence: recurrenceSchema }).strict().nullable(),
  })
  .strict() satisfies z.ZodType<EventUpdateBody>;

export const occurrenceParam = z.object({ occurrenceId: idSchema });
export const markParam = z.object({ occurrenceId: idSchema, memberId: identityIdSchema });
export const markBody = z.object({ present: z.boolean() }).strict() satisfies z.ZodType<MarkBody>;
export const attendanceQuery = z.object({
  alliance: idSchema.optional(),
  event: idSchema.optional(),
  period: z.enum(['4w', '8w']).default('4w'),
}) satisfies z.ZodType<AttendanceQuery>;

// The activity, gift codes, donations, alliances, exports and settings: the shapes only; the rules stay in the services.

export const activityQuery = z.object({
  group: z.enum(['members', 'events', 'giftcodes', 'donations', 'alliances', 'system']).optional(),
  actor: z.union([identityIdSchema, z.literal('system')]).optional(),
  q: z.string().max(64).optional(),
  // The cursor of the page before (at + id), read by the route.
  before: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

/** A gift code in a path: the pattern of the bot (3–32 letters and digits). */
export const giftCodeParam = z.object({ code: z.string().regex(GIFT_CODE_PATTERN, s.notAGiftCode) });
export const addCodeBody = z.object({ code: z.string().max(64) }).strict() satisfies z.ZodType<AddCodeBody>;
export const pauseQueueBody = z
  .object({ note: z.string().trim().min(1, s.noteLength).max(200, s.noteLength).optional() })
  .strict() satisfies z.ZodType<PauseQueueBody>;

export const donationsQuery = z.object({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, s.notAMonth)
    .optional(),
  tests: z.enum(['0', '1']).optional(),
}) satisfies z.ZodType<DonationsQuery>;
export const donationSettingsBody = z
  .object({
    description: z.string().max(1000),
    monthlyCosts: z.string().max(500),
    links: z.array(z.object({ label: z.string().max(80), url: z.string().max(512) }).strict()).max(5),
    monthlyGoal: z.string().max(20),
    coffeePrice: z.string().max(10),
  })
  .strict() satisfies z.ZodType<DonationSettingsBody>;

/** The kind and the state go to parseAllianceInput as they are: its messages say what is wrong. */
export const allianceBody = z
  .object({
    tag: z.string().max(8),
    name: z.string().max(64),
    kind: z.string().max(16),
    state: z.number().int(),
  })
  .strict() satisfies z.ZodType<AllianceBody>;
export const allianceParam = z.object({ id: idSchema });

/** The query of the matrix and the rank filter of the page (all, R4 and R5, or one rank). */
export const attendanceExportQuery = attendanceQuery.extend({
  rank: z.enum(['all', 'staff', 'R3', 'R2', 'R1']).default('all'),
});

/** A save of Settings → AI; the effort the model accepts is the rule of AiSettings. */
export const aiSettingsBody = z
  .object({
    feature: z.enum(AI_FEATURES),
    model: z.enum(AI_MODEL_IDS, s.aiModel).nullable(),
    effort: z.enum(EFFORTS, s.aiEffort).nullable(),
    monthlyBudgetUsd: z
      .number(s.aiBudget)
      .min(0.01, s.aiBudget)
      .max(1000, s.aiBudget)
      .multipleOf(0.01, s.aiBudget)
      .nullable(),
    userLimitPerHour: z.number(s.aiLimit).int(s.aiLimit).min(1, s.aiLimit).max(1000, s.aiLimit).nullable(),
  })
  .strict() satisfies z.ZodType<AiSettingsBody>;

/** A real day of the calendar as YYYY-MM-DD. */
const isDay = (value: string) => {
  const at = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === value;
};
/** The period of AI usage; its length is checked with the defaults (usageFilter). */
export const aiUsageQuery = z.object({
  from: z.string().refine(isDay, s.notADay).optional(),
  to: z.string().refine(isDay, s.notADay).optional(),
  feature: z.enum(AI_FEATURES).optional(),
}) satisfies z.ZodType<AiUsageQuery>;
