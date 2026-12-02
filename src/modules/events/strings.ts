export const eventsStrings = {
  // Forms: dates, times, recurrences
  invalidDate: 'Use the date format YYYY-MM-DD, e.g. 2026-12-01.',
  invalidTime: 'Use the time format HH:MM (24 hours, UTC), e.g. 18:30.',
  startInPast: 'That time has already passed. Pick a future date and time (UTC).',
  startTooFar: 'The first occurrence must be within one year from now.',
  invalidRecurrence:
    'Repeat must be one of: once, daily, every N days (1–365), weekly, or weekly with days like tue,thu.',
  firstDayNotInWeekdays: (day: string, days: string) =>
    `The first date is a ${day}, but the event repeats on ${days}. Pick a date on one of those days.`,
  invalidName: 'The event name must be 1–50 characters.',
  invalidDuration: 'The duration must be a number of minutes from 1 to 1440.',
  // The other fields of an event, edited from the panel.
  invalidEmoji: 'Pick one emoji (up to 10 characters).',
  invalidReminders: 'Use up to 5 different reminders, each 0–1440 minutes before the start.',
  invalidPostAhead: 'Post the announcement 0–168 hours before the start.',
  invalidOptions: 'Use up to 4 different answers, each 1–80 characters.',
  recurrenceOnce: 'Only once',
  recurrenceDaily: 'Every day',
  recurrenceDays: (n: number) => `Every ${n} days`,
  recurrenceWeekly: (days: string) => `Every week on ${days}`,
  reminders: (list: string) => `${list} min before`,
  noReminders: 'No reminders',

  // Announcements and reminders
  announcementTime: (unixTs: number) => `🕒 <t:${unixTs}:F> · <t:${unixTs}:R>`,
  announcementDuration: (minutes: number) => `⏱️ ${minutes} min`,
  announcementFooter: (eventId: number) => `Event #${eventId} · times are shown in your time zone`,
  previewFooter: 'Preview · times are shown in your time zone',
  endedTitle: (title: string) => `${title} · Ended`,
  cancelledTitle: (title: string) => `${title} · Cancelled`,
  reminderSoon: (title: string, unixTs: number) =>
    `⏰ **${title}** starts <t:${unixTs}:R> (<t:${unixTs}:t>).`,
  reminderNow: (title: string) => `🔔 **${title}** is starting now!`,
  reminderLink: (link: string) => `Details and answers: ${link}`,
  pausedArchived: (title: string) => `⏸️ Event **${title}** paused: its alliance is archived.`,

  // Answers and attendance
  answerSaved: (option: string) => `✅ Your answer: **${option}**. You can change it at any time.`,
  eventClosed: 'This event is no longer open for answers.',
  attendanceTitle: (title: string) => `Attendance · ${title}`,
  attendanceEmpty: 'Nobody has answered yet.',
  attendanceMore: (n: number) => `…and ${n} more (see the CSV file)`,
  // Attendance marked by the staff.
  occurrenceNotFound: 'Occurrence not found.',
  markNotEnded: 'You can mark attendance once the occurrence has ended.',
  markCancelled: 'This occurrence was cancelled, so there is no attendance to mark.',
  markNotMember: 'This member was not in the alliance when the occurrence started.',
  markNoButtons: 'This event has no answer buttons: mark each member by hand.',

  // New event wizard
  wizardStep1: '**New event** · step 1 of 3\nPick an event from the list, then press **Next**.',
  wizardStep3Create: (channelId: string | null) =>
    `**New event** · step 3 of 3\nThis is the announcement that will be posted in ${channelId ? `<#${channelId}>` : 'the events channel'}. Press **Confirm** to create the event.`,
  wizardStep3Edit: '**Edit event**\nCheck the new schedule, then press **Confirm**.',
  previewRepeats: (text: string) => `🔁 ${text}`,
  previewReminders: (text: string) => `⏰ Reminders: ${text}`,
  previewFirstPost: (unixTs: number) => `📣 The announcement is posted <t:${unixTs}:R>.`,
  wizardExpired: 'This form has expired. Please start again with New event or /event create.',
  wizardCancelled: 'Cancelled. Nothing was saved.',
  noPresetChosen: 'Pick an event from the list first.',
  unknownPreset: 'This event is not in the catalog any more. Please start again.',
  customChoice: 'Custom event',
  customChoiceDescription: 'Your own event: you choose the name and the duration',
  customStateChoice: 'Custom state event',
  customStateChoiceDescription: 'Your own event for the whole state (Admins)',
  eventCreated: (title: string, channelId: string, unixTs: number) =>
    `✅ **${title}** created in <#${channelId}>. First occurrence: <t:${unixTs}:F>.`,
  eventUpdated: (title: string, nextUnix: number | null) =>
    nextUnix === null
      ? `✅ **${title}** updated. It has no upcoming occurrence.`
      : `✅ **${title}** updated. Next occurrence: <t:${nextUnix}:F>.`,
  announcedKept: (unixTs: number) =>
    `ℹ️ The occurrence already announced for <t:${unixTs}:F> stays as it is. Press the button below to cancel it.`,
  cancelAnnouncement: 'Cancel the announcement',
  occurrenceGone: 'This occurrence is no longer upcoming. Open the event again to see its current schedule.',
  allianceInactive: 'This alliance is archived, so it cannot have events.',

  // Event management
  listTitle: 'Events',
  listEmpty: 'No events yet. Create one with New event or /event create.',
  listLine: (
    id: number,
    title: string,
    repeats: string,
    nextUnix: number | null,
    paused: boolean,
    tag: string | null,
  ) =>
    `**#${id}** ${tag ? `[${tag}] ` : ''}${title} · ${repeats} · ${
      nextUnix === null ? 'no upcoming occurrence' : `next <t:${nextUnix}:f>`
    }${paused ? ' · ⏸️ paused' : ''}`,
  listMore: (n: number) => `…and ${n} more. Use the /event commands with the event number for those.`,
  pickPlaceholder: 'Pick an event to manage',
  nextNone: 'No upcoming occurrence',
  statusActive: 'Active',
  statusPaused: 'Paused',
  cardFooter: (id: number, tag: string | null) => `Event #${id} · ${tag ?? 'State event'}`,
  paused: (title: string) =>
    `⏸️ **${title}** paused. An occurrence that was already announced still takes place.`,
  resumed: (title: string, nextUnix: number | null) =>
    nextUnix === null
      ? `▶️ **${title}** resumed. It has no upcoming occurrence.`
      : `▶️ **${title}** resumed. Next occurrence: <t:${nextUnix}:F>.`,
  alreadyPaused: 'This event is already paused.',
  notPaused: 'This event is not paused.',
  skipped: (title: string, skippedUnix: number, nextUnix: number | null) =>
    `⏭️ Skipped **${title}** on <t:${skippedUnix}:F>.${
      nextUnix === null ? '' : ` Next occurrence: <t:${nextUnix}:F>.`
    }`,
  noUpcoming: 'This event has no upcoming occurrence to skip.',
  confirmDelete: (title: string) => `Delete **${title}** and all its occurrences? This cannot be undone.`,
  deleted: (title: string) => `🗑️ Deleted **${title}**.`,
  eventNotFound: 'Event not found. Use /event list to see the event numbers.',
} as const;
