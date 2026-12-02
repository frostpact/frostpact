import type { AttachmentBuilder, EmbedBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { registerRsvpHandlers } from '../../../src/modules/events/handlers/rsvp.ts';
import type { RsvpService } from '../../../src/modules/events/rsvpService.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import type { Attendance } from '../../../src/modules/events/types.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { testIdentity } from '../../helpers/people.ts';

const actor: Actor = {
  identityId: testIdentity('staff-1'),
  discordUserId: 'staff-1',
  isAdmin: false,
  isModerator: false,
  allianceId: 3,
  level: 4,
};
const START = new Date('2026-12-01T18:00:00Z');
const attendance: Attendance = {
  event: {
    id: 7,
    allianceId: 3,
    presetKey: 'bear-trap-1',
    name: 'Bear Trap 1',
    emoji: '🐻',
    recurrence: { kind: 'every_n_days', intervalDays: 2 },
    anchorAt: START,
    durationMinutes: 30,
    reminderOffsetsMin: [30, 10, 0],
    postAheadHours: 24,
    mentionRole: true,
    rsvpOptions: ['Yes', 'No', 'Maybe'],
    channelId: 'events-ch',
    status: 'active',
    createdBy: testIdentity('staff-1'),
  },
  occurrence: {
    id: 12,
    eventId: 7,
    startsAt: START,
    messageId: 'm1',
    reminderMessageIds: [],
    rsvpOptions: null,
    status: 'posted',
  },
  entries: [
    {
      identityId: testIdentity('a'),
      discordUserId: 'a',
      displayName: 'Alpha',
      option: 'Yes',
      answeredAt: new Date('2026-11-30T11:00:00Z'),
    },
  ],
};

function setup() {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const rsvp = { answer: vi.fn(async () => 'No'), attendance: vi.fn(async () => attendance) };
  const ctx = {
    router,
    actors: { fromInteraction: vi.fn(async () => actor) },
    identities: { forDiscord: vi.fn(async (id: string) => testIdentity(id)) },
  } as unknown as ModuleContext;
  registerRsvpHandlers(ctx, rsvp as unknown as RsvpService);
  return { router, rsvp };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;

describe('answer and attendance buttons', () => {
  it('saves an answer and confirms it privately', async () => {
    const { router, rsvp } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'button',
      customId: 'events:rsvp:v1:12:1',
      userId: 'u9',
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(rsvp.answer).toHaveBeenCalledWith(testIdentity('u9'), 12, 1);
    expect(contentOf(calls[1]?.payload)).toBe(s.answerSaved('No'));
  });

  it('rejects a broken answer button', async () => {
    const { router, rsvp } = setup();
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'events:rsvp:v1:12:x' });
    await router.dispatch(interaction);
    expect(rsvp.answer).not.toHaveBeenCalled();
    expect(contentOf(calls.at(-1)?.payload)).toBe(coreStrings.unknownInteraction);
  });

  it('attaches the CSV to the attendance list', async () => {
    const { router, rsvp } = setup();
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'events:attendance:v1:12' });
    await router.dispatch(interaction);
    expect(rsvp.attendance).toHaveBeenCalledWith(actor, 12);
    const payload = calls[1]?.payload as { files: AttachmentBuilder[]; embeds: EmbedBuilder[] };
    expect(payload.files[0]?.name).toBe('attendance-7-20261201.csv');
    // The first three bytes are the UTF-8 byte order mark that makes Excel read the file as UTF-8.
    expect([...(payload.files[0]?.attachment as Buffer).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect((payload.files[0]?.attachment as Buffer).toString('utf8')).toBe(
      '\uFEFFuser_id,display_name,answer,answered_at_utc\r\na,Alpha,Yes,2026-11-30T11:00:00.000Z\r\n',
    );
    expect(payload.embeds[0]?.toJSON().title).toBe(s.attendanceTitle('🐻 Bear Trap 1'));
  });
});
