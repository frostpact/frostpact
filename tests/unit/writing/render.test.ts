import { describe, expect, it } from 'vitest';
import { draftReply, fenced, outcomeText } from '../../../src/modules/writing/render.ts';
import type { WritingDraft } from '../../../src/modules/writing/writingService.ts';

const draft: WritingDraft = {
  id: '2b0c1c7e-6a52-4c39-9f6a-3f1d2c0e5a11',
  kind: 'create',
  origin: 'draft',
  forumId: '310000000000000001',
  postId: null,
  language: 'en',
  title: 'Bear Trap',
  tagIds: ['12'],
  messages: ['# Bear Trap\nAt **12:00 UTC**.', '## Rallies\n```\njoin\n```'],
  changes: [],
  questions: ['At what time does Trap 2 start?'],
  current: null,
  createdAt: new Date('2026-12-06T10:00:00Z'),
  expiresAt: new Date('2026-12-07T10:00:00Z'),
  publishedPostId: null,
};
const tags = [
  { id: '11', name: 'Events' },
  { id: '12', name: 'Heroes' },
];

describe('draftReply', () => {
  it('heads the reply with the forum, the title, the tags, the questions and when it expires', () => {
    const { head } = draftReply(draft, tags, null, false);
    expect(head.content).toContain('<#310000000000000001>');
    expect(head.content).toContain('**Title:** Bear Trap');
    expect(head.content).toContain('**Tags:** Heroes');
    expect(head.content).toContain('1. At what time does Trap 2 start?');
    expect(head.content).toContain('<t:1796637600:f>');
    expect(head.components).toEqual([]);
  });

  it('adds Open in portal for a forum linked to the portal, and says when the language was not recognised', () => {
    const link = 'https://portal.example.org/portal/chat/forum/310000000000000001/new?draft=x';
    const { head } = draftReply(draft, tags, link, true);
    const [row] = head.components.map((c) => c.toJSON());
    expect(row?.components[0]).toMatchObject({ label: 'Open in portal', url: link, style: 5 });
    expect(head.content).toContain('The language was not recognised: the draft is in English.');
  });

  it('puts every message in its own code block, numbered, within the length of a message of Discord', () => {
    const { messages } = draftReply({ ...draft, messages: ['x'.repeat(1900), 'y'] }, tags, null, false);
    expect(messages[0]?.startsWith('**Message 1 of 2**\n```md\n')).toBe(true);
    expect(messages.every((m) => m.length <= 2000)).toBe(true);
  });

  it('keeps the head within 2000 characters', () => {
    const long = { ...draft, questions: Array(5).fill('q'.repeat(600)) };
    expect(draftReply(long, tags, null, false).head.content.length).toBeLessThanOrEqual(2000);
  });
});

describe('fenced', () => {
  it('keeps a code block of the draft from closing the fence', () => {
    expect(fenced('a\n```\nb\n```')).toBe('```md\na\n`​``\nb\n`​``\n```');
  });
});

describe('outcomeText', () => {
  it('says why there is no draft', () => {
    expect(outcomeText({ kind: 'budget', until: new Date('2027-01-01T00:00:00Z') })).toBe(
      'The writing help is paused until <t:1798761600:D>.',
    );
    expect(outcomeText({ kind: 'limited', retryAfterSeconds: 61 })).toBe(
      'You asked for many drafts in the last hour: try again in 2 min.',
    );
    expect(outcomeText({ kind: 'invalid' })).toBe('Try again with shorter notes.');
    expect(outcomeText({ kind: 'refused' })).toBe("The assistant couldn't help with this text.");
    expect(outcomeText({ kind: 'unavailable' })).toBe("The assistant didn't answer, try again.");
    expect(outcomeText({ kind: 'no_credits' })).toBe(
      'This server has no writing credits left. An Admin can add more from the hosting platform.',
    );
    expect(outcomeText({ kind: 'busy' })).toBe('Your other draft is still being written: wait for it.');
  });
});
