import { z } from 'zod';
import { UserFacingError } from '../../core/errors.ts';
import { canManageEvents, type Actor } from '../../core/permissions.ts';
import type { SessionStore } from '../../core/sessions.ts';
import { coreStrings } from '../../core/strings.ts';
import { HOUR_MS, unix } from '../structure/duration.ts';
import type { SetupService } from '../structure/setupService.ts';
import type { EventService } from './eventService.ts';
import {
  CUSTOM_KEY,
  CUSTOM_STATE_KEY,
  customPreset,
  MAX_DURATION_MIN,
  MAX_NAME,
  presetAllianceId,
} from './presets.ts';
import { dateInput, parseRecurrence, parseStart, recurrenceInput, timeInput } from './recurrence.ts';
import { eventTitle, type AnnouncementView } from './render.ts';
import { eventsStrings as s } from './strings.ts';
import type { EventPreset, EventRow, Recurrence } from './types.ts';

export const WIZARD_KIND = 'events.wizard';

const formSchema = z.object({
  date: z.string(),
  time: z.string(),
  repeat: z.string(),
  name: z.string(),
  duration: z.string(),
});

/** The new or edited event apart from its schedule. */
const templateSchema = z.object({
  allianceId: z.number().int().nullable(),
  presetKey: z.string().nullable(),
  name: z.string(),
  emoji: z.string(),
  durationMinutes: z.number().int(),
  reminderOffsetsMin: z.array(z.number().int()),
  postAheadHours: z.number().int(),
  rsvpOptions: z.array(z.string()),
  /** A custom event takes its name and duration from the form. */
  custom: z.boolean(),
  /** What the Repeat field proposes. */
  repeat: z.string(),
});

const recurrenceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once') }),
  z.object({ kind: z.literal('every_n_days'), intervalDays: z.number().int() }),
  z.object({ kind: z.literal('weekly'), weekdays: z.array(z.number().int()) }),
]);

const stateSchema = z.object({
  mode: z.enum(['create', 'edit']),
  eventId: z.number().int().nullable(),
  /** The alliance of the panel or of the command; state presets ignore it. */
  contextAllianceId: z.number().int().nullable(),
  /** The key picked on step 1 (create only). */
  picked: z.string().nullable(),
  template: templateSchema.nullable(),
  /** The text typed in the form, kept for Back and Try again. */
  form: formSchema.nullable(),
  /** Set once the form is valid. */
  startsAt: z.string().nullable(),
  recurrence: recurrenceSchema.nullable(),
  mentionRole: z.boolean(),
});

type WizardState = z.infer<typeof stateSchema>;
type Template = z.infer<typeof templateSchema>;
export type FormInput = z.infer<typeof formSchema>;

export interface PresetChoice {
  value: string;
  label: string;
  description: string;
  emoji: string;
}

export interface WizardForm {
  mode: 'create' | 'edit';
  /** Custom events also ask for the name and the duration. */
  custom: boolean;
  values: FormInput;
}

export interface WizardPreview {
  sessionId: string;
  mode: 'create' | 'edit';
  view: AnnouncementView;
  channelId: string | null;
  recurrence: Recurrence;
  reminderOffsetsMin: number[];
  mentionRole: boolean;
  firstPostAt: Date;
}

/** What Confirm tells the person, and the announcement a button may still cancel (edit mode only). */
export interface ConfirmResult {
  content: string;
  cancel: { eventId: number; occurrenceId: number; startsAt: Date } | null;
}

export interface WizardDeps {
  sessions: SessionStore;
  presets: readonly EventPreset[];
  events: EventService;
  setup: SetupService;
}

/** Everything Confirm needs, read from a session whose form is valid. */
interface Resolved {
  template: Template;
  startsAt: Date;
  recurrence: Recurrence;
  name: string;
  durationMinutes: number;
}

export class WizardService {
  private readonly deps: WizardDeps;

  constructor(deps: WizardDeps) {
    this.deps = deps;
  }

  /** Alliance presets need the staff of that alliance, state presets an Admin. The custom events come first, so nobody has to scroll for them. */
  choices(actor: Actor, contextAllianceId: number | null): PresetChoice[] {
    const alliance = contextAllianceId !== null && canManageEvents(actor, contextAllianceId);
    const state = canManageEvents(actor, null);
    const choices: PresetChoice[] = [];
    if (alliance) {
      choices.push({
        value: CUSTOM_KEY,
        label: s.customChoice,
        description: s.customChoiceDescription,
        emoji: '📅',
      });
    }
    if (state) {
      choices.push({
        value: CUSTOM_STATE_KEY,
        label: s.customStateChoice,
        description: s.customStateChoiceDescription,
        emoji: '📅',
      });
    }
    for (const p of this.deps.presets) {
      if (p.scope === 'alliance' ? alliance : state)
        choices.push({ value: p.key, label: p.name, description: p.description, emoji: p.emoji });
    }
    return choices;
  }

  async start(
    actor: Actor,
    contextAllianceId: number | null,
    now = new Date(),
  ): Promise<{ sessionId: string; choices: PresetChoice[] }> {
    const choices = this.choices(actor, contextAllianceId);
    if (choices.length === 0) throw new UserFacingError(coreStrings.noPermission);
    const state: WizardState = {
      mode: 'create',
      eventId: null,
      contextAllianceId,
      picked: null,
      template: null,
      form: null,
      startsAt: null,
      recurrence: null,
      mentionRole: true,
    };
    return {
      sessionId: await this.deps.sessions.create(wizardUser(actor), WIZARD_KIND, state, now),
      choices,
    };
  }

  async pick(
    sessionId: string,
    actor: Actor,
    presetKey: string,
    now = new Date(),
  ): Promise<{ choices: PresetChoice[]; picked: string }> {
    const state = await this.load(sessionId, wizardUser(actor), now);
    const choices = this.choices(actor, state.contextAllianceId);
    const preset = choices.some((c) => c.value === presetKey) ? this.preset(presetKey) : undefined;
    if (!preset) throw new UserFacingError(s.unknownPreset);
    // Another preset brings its own proposals: what was typed for the previous one is dropped.
    const reset = state.picked === presetKey ? {} : { form: null, startsAt: null, recurrence: null };
    await this.deps.sessions.save(
      sessionId,
      { ...state, ...reset, picked: presetKey, template: fromPreset(preset, state.contextAllianceId) },
      now,
    );
    return { choices, picked: presetKey };
  }

  /** What the schedule form shows: the text typed before, or the proposals of the preset or of the event. */
  async form(sessionId: string, userId: string, now = new Date()): Promise<WizardForm> {
    const state = await this.load(sessionId, userId, now);
    const t = state.template;
    if (!t) throw new UserFacingError(s.noPresetChosen);
    const values = state.form ?? {
      date: '',
      time: '',
      repeat: t.repeat,
      name: '',
      duration: t.custom ? String(t.durationMinutes) : '',
    };
    return { mode: state.mode, custom: t.custom, values };
  }

  /** Keeps the typed text first (for Back and Try again), then checks it. */
  async submitForm(
    sessionId: string,
    userId: string,
    input: FormInput,
    now = new Date(),
  ): Promise<WizardPreview> {
    const state = await this.load(sessionId, userId, now);
    if (!state.template) throw new UserFacingError(s.noPresetChosen);
    const typed: WizardState = { ...state, form: input, startsAt: null, recurrence: null };
    await this.deps.sessions.save(sessionId, typed, now);
    const startsAt = parseStart(input.date, input.time, now);
    const recurrence = parseRecurrence(input.repeat, startsAt);
    const valid: WizardState = { ...typed, startsAt: startsAt.toISOString(), recurrence };
    const resolved = resolve(valid);
    await this.deps.sessions.save(sessionId, valid, now);
    return this.preview(sessionId, valid, resolved, now);
  }

  async toggleMention(sessionId: string, userId: string, now = new Date()): Promise<WizardPreview> {
    const state = await this.load(sessionId, userId, now);
    const next: WizardState = { ...state, mentionRole: !state.mentionRole };
    const resolved = resolve(next);
    await this.deps.sessions.save(sessionId, next, now);
    return this.preview(sessionId, next, resolved, now);
  }

  /** Creates or updates the event (with the permissions checked again) and closes the session. */
  async confirm(sessionId: string, actor: Actor, now = new Date()): Promise<ConfirmResult> {
    // The claim is atomic: a second Confirm on the same session finds nothing and stops here.
    const parsed = stateSchema.safeParse(
      await this.deps.sessions.claim(sessionId, wizardUser(actor), WIZARD_KIND, now),
    );
    if (!parsed.success) throw new UserFacingError(s.wizardExpired);
    const state = parsed.data;
    let result: ConfirmResult;
    try {
      result = await this.apply(state, actor, now);
    } catch (error) {
      // Back and Try again keep working after, for example, a start time that has passed.
      await this.deps.sessions.save(sessionId, state, now);
      throw error;
    }
    await this.deps.sessions.remove(sessionId);
    return result;
  }

  private async apply(state: WizardState, actor: Actor, now: Date): Promise<ConfirmResult> {
    const { template: t, startsAt, recurrence, name, durationMinutes } = resolve(state);
    if (state.mode === 'edit') {
      const { summary, announced } = await this.deps.events.updateSchedule(
        actor,
        state.eventId ?? 0,
        { startsAt, recurrence, mentionRole: state.mentionRole },
        now,
      );
      const next = summary.next ? unix(summary.next.startsAt) : null;
      let content = s.eventUpdated(eventTitle(summary.event), next);
      if (announced) content += `\n${s.announcedKept(unix(announced.startsAt))}`;
      const cancel = announced
        ? { eventId: summary.event.id, occurrenceId: announced.id, startsAt: announced.startsAt }
        : null;
      return { content, cancel };
    }
    const { event, first } = await this.deps.events.create(
      actor,
      {
        allianceId: t.allianceId,
        presetKey: t.presetKey,
        name,
        emoji: t.emoji,
        recurrence,
        startsAt,
        durationMinutes,
        reminderOffsetsMin: t.reminderOffsetsMin,
        postAheadHours: t.postAheadHours,
        mentionRole: state.mentionRole,
        rsvpOptions: t.rsvpOptions,
      },
      now,
    );
    return {
      content: s.eventCreated(eventTitle(event), event.channelId, unix(first.startsAt)),
      cancel: null,
    };
  }

  async cancel(sessionId: string, userId: string, now = new Date()): Promise<void> {
    if ((await this.deps.sessions.get(sessionId, userId, WIZARD_KIND, now)) !== null) {
      await this.deps.sessions.remove(sessionId);
    }
  }

  /** Edit schedule: the form starts from the next occurrence (or from the first one) of the event. */
  async startEdit(
    actor: Actor,
    eventId: number,
    now = new Date(),
  ): Promise<{ sessionId: string; form: WizardForm }> {
    const { event, next } = await this.deps.events.summary(actor, eventId, now);
    const first = next?.startsAt ?? event.anchorAt;
    const template = fromEvent(event);
    const values: FormInput = {
      date: dateInput(first),
      time: timeInput(first),
      repeat: template.repeat,
      name: '',
      duration: '',
    };
    const state: WizardState = {
      mode: 'edit',
      eventId: event.id,
      contextAllianceId: event.allianceId,
      picked: null,
      template,
      form: values,
      startsAt: null,
      recurrence: null,
      mentionRole: event.mentionRole,
    };
    const sessionId = await this.deps.sessions.create(wizardUser(actor), WIZARD_KIND, state, now);
    return { sessionId, form: { mode: 'edit', custom: false, values } };
  }

  private preset(key: string): EventPreset | undefined {
    if (key === CUSTOM_KEY) return customPreset('alliance');
    if (key === CUSTOM_STATE_KEY) return customPreset('state');
    return this.deps.presets.find((p) => p.key === key);
  }

  private async preview(
    sessionId: string,
    state: WizardState,
    r: Resolved,
    now: Date,
  ): Promise<WizardPreview> {
    const t = r.template;
    return {
      sessionId,
      mode: state.mode,
      view: {
        eventId: null,
        occurrenceId: null,
        name: r.name,
        emoji: t.emoji,
        durationMinutes: r.durationMinutes,
        rsvpOptions: t.rsvpOptions,
        startsAt: r.startsAt,
        status: 'posted',
        counts: new Map(),
      },
      channelId: await this.deps.setup.channelId('events', t.allianceId),
      recurrence: r.recurrence,
      reminderOffsetsMin: t.reminderOffsetsMin,
      mentionRole: state.mentionRole,
      firstPostAt: new Date(Math.max(now.getTime(), r.startsAt.getTime() - t.postAheadHours * HOUR_MS)),
    };
  }

  private async load(sessionId: string, userId: string, now: Date): Promise<WizardState> {
    const parsed = stateSchema.safeParse(await this.deps.sessions.get(sessionId, userId, WIZARD_KIND, now));
    if (!parsed.success) throw new UserFacingError(s.wizardExpired);
    return parsed.data;
  }
}

function resolve(state: WizardState): Resolved {
  const t = state.template;
  if (!t || !state.form || state.startsAt === null || !state.recurrence) {
    throw new UserFacingError(s.wizardExpired);
  }
  return {
    template: t,
    startsAt: new Date(state.startsAt),
    recurrence: state.recurrence,
    name: t.custom ? customName(state.form.name) : t.name,
    durationMinutes: t.custom ? customDuration(state.form.duration) : t.durationMinutes,
  };
}

function customName(raw: string): string {
  const name = raw.trim();
  if (name.length < 1 || name.length > MAX_NAME || /[\r\n]/.test(name))
    throw new UserFacingError(s.invalidName);
  return name;
}

function customDuration(raw: string): number {
  const minutes = /^\s*\d{1,4}\s*$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_DURATION_MIN) {
    throw new UserFacingError(s.invalidDuration);
  }
  return minutes;
}

function fromPreset(p: EventPreset, contextAllianceId: number | null): Template {
  const custom = p.key === CUSTOM_KEY || p.key === CUSTOM_STATE_KEY;
  return {
    allianceId: presetAllianceId(p, contextAllianceId),
    presetKey: custom ? null : p.key,
    name: p.name,
    emoji: p.emoji,
    durationMinutes: p.durationMinutes,
    reminderOffsetsMin: p.reminderOffsetsMin,
    postAheadHours: p.postAheadHours,
    rsvpOptions: p.rsvpOptions,
    custom,
    repeat: recurrenceInput(p.defaultRecurrence),
  };
}

function fromEvent(e: EventRow): Template {
  return {
    allianceId: e.allianceId,
    presetKey: e.presetKey,
    name: e.name,
    emoji: e.emoji,
    durationMinutes: e.durationMinutes,
    reminderOffsetsMin: e.reminderOffsetsMin,
    postAheadHours: e.postAheadHours,
    rsvpOptions: e.rsvpOptions,
    custom: false,
    repeat: recurrenceInput(e.recurrence),
  };
}

/** The wizard lives on Discord (its sessions are keyed by the snowflake): an actor without one never gets here. */
function wizardUser(actor: Actor): string {
  if (actor.discordUserId === null) throw new Error('the event wizard needs a Discord user');
  return actor.discordUserId;
}
