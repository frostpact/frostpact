import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import type { WritingTag } from '../../adapters/writing.ts';
import { writingStrings as s } from './strings.ts';
import type { WriteOutcome, WritingDraft } from './writingService.ts';

const MESSAGE_MAX = 2000;
const unix = (d: Date) => Math.floor(d.getTime() / 1000);

/** A message of the draft in a code block, so Discord keeps its formatting for copying; a fence inside cannot close it. */
export function fenced(text: string): string {
  return `\`\`\`md\n${text.replaceAll('```', '`​``')}\n\`\`\``;
}

/** Within one message of Discord. */
function fit(text: string): string {
  return text.length <= MESSAGE_MAX ? text : `${text.slice(0, MESSAGE_MAX - 1)}…`;
}

export function outcomeText(outcome: Exclude<WriteOutcome, { kind: 'written' }>): string {
  switch (outcome.kind) {
    case 'budget':
      return s.paused(unix(outcome.until));
    case 'limited':
      return s.limited(Math.ceil(outcome.retryAfterSeconds / 60));
    case 'no_credits':
      return s.noCredits;
    case 'busy':
      return s.busy;
    case 'refused':
      return s.refused;
    case 'invalid':
      return s.invalid;
    case 'unavailable':
      return s.unavailable;
  }
}

/** The private reply of /draft: a head (title, tags, questions, Open in portal) and one message per message of the post. */
export function draftReply(
  draft: WritingDraft,
  tags: readonly WritingTag[],
  link: string | null,
  languageUnknown: boolean,
): {
  head: { content: string; components: ActionRowBuilder<MessageActionRowComponentBuilder>[] };
  messages: string[];
} {
  const names = tags.filter((t) => draft.tagIds.includes(t.id)).map((t) => t.name);
  const lines = [
    s.draftFor(draft.forumId, unix(draft.expiresAt)),
    s.title(draft.title ?? ''),
    names.length > 0 ? s.tags(names.join(', ')) : s.noTags,
  ];
  if (languageUnknown) lines.push(s.languageUnknown);
  if (draft.questions.length > 0) {
    lines.push('', s.questionsHead, ...draft.questions.map((q, i) => `${i + 1}. ${q}`));
  }
  lines.push('', s.copyHint);
  const components = link
    ? [
        new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
          new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(s.openInPortal).setURL(link),
        ),
      ]
    : [];
  const total = draft.messages.length;
  return {
    head: { content: fit(lines.join('\n')), components },
    messages: draft.messages.map((m, i) => fit(`${s.messageHead(i + 1, total)}\n${fenced(m)}`)),
  };
}
