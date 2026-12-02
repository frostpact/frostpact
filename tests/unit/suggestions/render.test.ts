import type { ModalBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  statusDm,
  statusNotice,
  suggestionMessage,
  type SuggestionView,
} from '../../../src/modules/suggestions/render.ts';
import { suggestionsStrings as s } from '../../../src/modules/suggestions/strings.ts';
import { newSuggestionModal, panelButtons, statusModal } from '../../../src/modules/suggestions/ui.ts';
import { customIdsOf } from '../../fakes/payload.ts';

const signed: SuggestionView = {
  id: 12,
  anonymous: false,
  body: 'Two **bear** traps a day',
  authorName: 'Frosty_King',
  status: 'open',
  statusReason: null,
};
const embedOf = (payload: { embeds?: { toJSON(): unknown }[] }) =>
  payload.embeds?.[0]?.toJSON() as {
    description?: string;
    fields?: { name: string; value: string }[];
    footer?: { text: string };
  };
const labelsOf = (payload: { components?: { toJSON(): unknown }[] }) =>
  (payload.components?.[0]?.toJSON() as { components: { label?: string }[] }).components.map((c) => c.label);
type ModalJson = {
  component: { custom_id: string; required?: boolean; options?: { value: string; default?: boolean }[] };
};
const modalParts = (modal: ModalBuilder) =>
  modal.toJSON().components.map((c) => (c as unknown as ModalJson).component);

describe('suggestion messages', () => {
  it('signs the post with the server name and shows the status, the number and the votes', () => {
    const message = suggestionMessage(signed, { up: 3, down: 1 });
    expect(message.allowedMentions).toEqual({ parse: [] });
    const embed = embedOf(message);
    expect(embed.description).toBe('Two \\*\\*bear\\*\\* traps a day\n\nby Frosty\\_King');
    expect(embed.fields).toEqual([{ name: 'Status', value: 'Open', inline: true }]);
    expect(embed.footer?.text).toBe('Suggestion #12');
    expect(customIdsOf(message)).toEqual([
      'suggestions:vote:v1:12:up',
      'suggestions:vote:v1:12:down',
      'suggestions:status:v1:12',
    ]);
    expect(labelsOf(message)).toEqual(['👍 3', '👎 1', 'Change status']);
  });

  it('never shows who wrote an anonymous suggestion', () => {
    const anonymous = { ...signed, anonymous: true, authorName: null };
    const embed = embedOf(suggestionMessage(anonymous, { up: 0, down: 0 }));
    expect(embed.description).toBe(`Two \\*\\*bear\\*\\* traps a day\n\n${s.byAnonymous}`);
    expect(JSON.stringify(embed)).not.toContain('Frosty');
  });

  it('adds the reason of the status, escaped', () => {
    const rejected = { ...signed, status: 'rejected' as const, statusReason: 'Too *costly*' };
    expect(embedOf(suggestionMessage(rejected, { up: 0, down: 2 })).fields).toEqual([
      { name: 'Status', value: 'Rejected', inline: true },
      { name: 'Reason', value: 'Too \\*costly\\*' },
    ]);
  });

  it('writes the status change in the post without pinging, and tells the author by DM', () => {
    expect(statusNotice('accepted', '<@r5>', 'Good _idea_')).toEqual({
      content: '🏷️ Status: **Accepted** by <@r5> — Good \\_idea\\_',
      allowedMentions: { parse: [] },
    });
    expect(statusNotice('under_review', '<@r5>', null).content).toBe('🏷️ Status: **Under review** by <@r5>');
    expect(statusDm('More *traps*', 'done', null)).toEqual({
      content: '🏷️ Your suggestion **More \\*traps\\*** is now **Done**.',
      allowedMentions: { parse: [] },
    });
    expect(statusDm('Traps', 'rejected', 'No').content).toBe(
      '🏷️ Your suggestion **Traps** is now **Rejected**.\nReason: No',
    );
  });
});

describe('suggestion forms', () => {
  it('has New suggestion on the panel', () => {
    expect(panelButtons().map((b) => b.toJSON())).toEqual([
      expect.objectContaining({ custom_id: 'suggestions:new:v1', label: 'New suggestion' }),
    ]);
  });

  it('asks the title, the description and whether to post anonymously, No by default', () => {
    const modal = newSuggestionModal();
    expect(modal.toJSON().custom_id).toBe('suggestions:new-submit:v1');
    const [title, description, anonymous] = modalParts(modal);
    expect([title?.custom_id, description?.custom_id, anonymous?.custom_id]).toEqual([
      'title',
      'description',
      'anonymous',
    ]);
    expect(anonymous?.options).toEqual([
      { label: 'No', value: 'no', default: true },
      { label: 'Yes', value: 'yes' },
    ]);
  });

  it('offers every status with the current one selected, and an optional reason', () => {
    const modal = statusModal(12, 'rejected');
    expect(modal.toJSON().custom_id).toBe('suggestions:status-submit:v1:12');
    const [status, reason] = modalParts(modal);
    expect(status?.options?.map((o) => [o.value, o.default ?? false])).toEqual([
      ['open', false],
      ['under_review', false],
      ['accepted', false],
      ['rejected', true],
      ['done', false],
    ]);
    expect(reason).toMatchObject({ custom_id: 'reason', required: false });
  });
});
