import type { SuggestionStatus } from './types.ts';

export const suggestionsStrings = {
  // Panel
  panelTitle: '💡 Suggestions',
  panelBody: [
    'Have an idea for the alliances or the server? Press **New suggestion**.',
    "Everyone can vote 👍 / 👎 on a suggestion and reply in its post. The R5s of the author's alliance, the Moderators and the Admins set its status.",
    'You can post anonymously: then only the Admins can find out who wrote it.',
    'One suggestion every 10 minutes per person.',
  ].join('\n'),
  statusLabel: {
    open: 'Open',
    under_review: 'Under review',
    accepted: 'Accepted',
    rejected: 'Rejected',
    done: 'Done',
  } satisfies Record<SuggestionStatus, string>,

  // New suggestion
  membersOnly: 'Suggestions are for approved members. Register in #welcome first.',
  tooSoon: (unixTs: number) => `You can post one suggestion every 10 minutes. Try again <t:${unixTs}:R>.`,
  invalidTitle: 'The title must be 1–100 characters.',
  invalidDescription: 'The description must be 1–2000 characters.',
  created: (threadId: string) => `✅ Suggestion posted: <#${threadId}>.`,
  byAuthor: (name: string) => `by ${name}`,
  byAnonymous: 'by Anonymous member',
  footer: (id: number) => `Suggestion #${id}`,

  // Votes
  voteSaved: (value: 1 | -1) => `${value === 1 ? '👍' : '👎'} Vote saved.`,
  voteRemoved: 'Vote removed.',
  votesClosed: 'This suggestion is closed, so it takes no more votes.',

  // Status
  invalidReason: 'The reason must be at most 500 characters.',
  statusNotice: (label: string, who: string, reason: string | null) =>
    `🏷️ Status: **${label}** by ${who}${reason ? ` — ${reason}` : ''}`,
  statusChanged: (label: string) => `✅ Status set to **${label}**.`,
  statusDm: (title: string, label: string, reason: string | null) =>
    `🏷️ Your suggestion **${title}** is now **${label}**.${reason ? `\nReason: ${reason}` : ''}`,

  // Lookups
  notASuggestion: 'Use this command inside the post of a suggestion in #suggestions.',
  notFound: (id: number) => `There is no suggestion #${id}.`,
  postGone: 'The post of this suggestion was deleted, so it cannot be changed any more.',
  authorIs: (id: number, who: string, anonymous: boolean) =>
    `Suggestion #${id} was posted by ${who}${anonymous ? ' anonymously' : ''}. This lookup is logged.`,
} as const;
