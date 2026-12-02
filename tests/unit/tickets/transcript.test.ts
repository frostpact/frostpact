import { AttachmentBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import type { ChannelMessage } from '../../../src/core/gateway/types.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { ticketsStrings as s } from '../../../src/modules/tickets/strings.ts';
import {
  closeLog,
  renderTranscript,
  TRANSCRIPT_MAX,
  type TranscriptHeader,
} from '../../../src/modules/tickets/transcript.ts';
import { testIdentity } from '../../helpers/people.ts';
import type { ApplicationForm } from '../../../src/modules/tickets/types.ts';

const header: TranscriptHeader = {
  name: 'ticket-0042-support',
  type: 'support',
  author: { id: 'u1', name: 'Frosty' },
  allianceTag: 'ELM',
  openedAt: new Date('2026-12-01T10:00:00Z'),
  claimedBy: null,
  closedBy: { id: 'r4', name: 'Staffer' },
  closedAt: new Date('2026-12-02T08:30:00Z'),
  reason: 'Solved',
  form: { type: 'support', topic: 'Nick', description: 'Broken' },
  flags: [],
  cardMessageId: 'card',
  reported: null,
};
const message = (over: Partial<ChannelMessage>): ChannelMessage => ({
  id: 'm',
  authorId: 'u1',
  authorName: 'Frosty',
  authorBot: false,
  createdAt: new Date('2026-12-01T10:05:00Z'),
  content: '',
  attachments: [],
  embeds: [],
  ...over,
});

describe('ticket transcript people', () => {
  const lines = (over: Partial<TranscriptHeader>) =>
    renderTranscript({ ...header, ...over }, { messages: [], truncated: false });

  it('writes a person without Discord as (portal), never as a uuid', () => {
    const id = testIdentity('ana');
    expect(lines({ author: { id, name: 'Ana' } })).toContain('Author: Ana (portal)');
    expect(lines({ author: { id, name: 'Ana' } })).not.toContain(id);
  });

  it('keeps the snowflake of a person with Discord', () => {
    const author = { id: '200000000000000002', name: 'Vik' };
    expect(lines({ author })).toContain('Author: Vik (200000000000000002)');
  });

  it('names the reported person without Discord', () => {
    const form = { type: 'report', reportedUserId: '', what: 'Spam' } as const;
    expect(lines({ type: 'report', form, reported: 'Olga' })).toContain('Reported user: Olga (portal)');
  });
});

describe('ticket transcript', () => {
  it('has a header and one entry per message, with attachments and the embeds of the bot', () => {
    const text = renderTranscript(header, {
      truncated: false,
      messages: [
        message({
          authorId: 'bot',
          authorName: 'Test Bot',
          authorBot: true,
          createdAt: new Date('2026-12-01T10:00:00Z'),
          content: '<@&r4> 🎫 New ticket',
          embeds: [
            {
              title: 'Ticket #0042',
              description: '**Description**\nBroken',
              fields: [{ name: 'Topic', value: 'Nick' }],
            },
          ],
        }),
        message({ content: 'first line\nsecond line', attachments: ['a.png', 'b.pdf'] }),
      ],
    });
    expect(text).toBe(
      [
        'Transcript of ticket-0042-support',
        'Type: Member support',
        'Author: Frosty (u1)',
        'Alliance: ELM',
        'Opened: 2026-12-01 10:00 UTC',
        'Claimed by: —',
        'Closed by: Staffer (r4)',
        'Closed: 2026-12-02 08:30 UTC',
        'Reason: Solved',
        'Messages: 2',
        '',
        'Topic: Nick',
        'Description: Broken',
        '',
        '[2026-12-01 10:00 UTC] Test Bot (bot): <@&r4> 🎫 New ticket',
        '    Ticket #0042',
        '    **Description**',
        '    Broken',
        '    Topic: Nick',
        '[2026-12-01 10:05 UTC] Frosty (u1): first line',
        '    second line [attachments: a.png, b.pdf]',
        '',
      ].join('\n'),
    );
  });

  it('writes the form as it was typed, and leaves out the card that shows it escaped', () => {
    const text = renderTranscript(
      {
        ...header,
        form: { type: 'support', topic: 'My *name*', description: 'It is wrong_ish\n[see](https://e.vil)' },
      },
      {
        truncated: false,
        messages: [
          message({
            id: 'card',
            authorId: 'bot',
            authorName: 'Test Bot',
            authorBot: true,
            content: '<@&r4> 🎫 New ticket',
            embeds: [
              {
                title: 'Ticket #0042',
                description: '**Description**\nIt is wrong\\_ish\n\\[see](https://e.vil)',
                fields: [{ name: 'Topic', value: 'My \\*name\\*' }],
              },
            ],
          }),
        ],
      },
    );
    expect(text).toContain('Topic: My *name*\nDescription: It is wrong_ish\n    [see](https://e.vil)\n');
    expect(text).toContain('[2026-12-01 10:05 UTC] Test Bot (bot): <@&r4> 🎫 New ticket\n');
    expect(text).not.toContain('Ticket #0042');
    expect(text).not.toContain('\\');
  });

  it('writes an application with its warnings and what Whiteout Stats found, and a report with its user', () => {
    const application: ApplicationForm = {
      type: 'application',
      fid: '123456789',
      furnaceLevel: 25,
      why: 'We **love** bears',
      discordName: 'Frosty',
      lookup: 'found',
      player: {
        fid: '123456789',
        nickname: 'Frosty_Chief',
        furnaceLevel: 80,
        kid: 1234,
        allianceTag: 'ZZZ',
        allianceRank: 'R3',
      },
      previouslyApproved: false,
    };
    const formOf = (h: TranscriptHeader) =>
      renderTranscript(h, { truncated: false, messages: [] }).split('\n').slice(11, -2);
    const flag = membersStrings.flagOtherAlliance('ZZZ');
    expect(formOf({ ...header, type: 'application', form: application, flags: [flag] })).toEqual([
      flag,
      'Player ID: 123456789',
      'Nickname: Frosty_Chief',
      'Furnace: FC10',
      'State: 1234',
      'In game: ZZZ (R3)',
      'Why do you want to join?: We **love** bears',
    ]);
    const notFound: ApplicationForm = { ...application, lookup: 'not_found', player: null };
    expect(formOf({ ...header, type: 'application', form: notFound })).toEqual([
      s.cardNoFlags,
      'Player ID: 123456789',
      'Nickname: ?',
      'Furnace: F25',
      'State: ?',
      `In game: ${membersStrings.inGameUnknown}`,
      'Why do you want to join?: We **love** bears',
    ]);
    const report = { type: 'report', reportedUserId: 'u9', what: 'Spam' } as const;
    expect(formOf({ ...header, type: 'report', form: report })).toEqual([
      'Reported user: u9',
      'What happened?: Spam',
    ]);
  });

  it('says when it was cut short', () => {
    const text = renderTranscript(header, { truncated: true, messages: [message({ content: 'x' })] });
    expect(text.trimEnd().split('\n').at(-1)).toBe(s.transcriptTruncated(TRANSCRIPT_MAX));
  });

  it('names a person without Discord and the bot in the log instead of mentioning them', () => {
    const portal = '4b1f6a52-0c3d-4e8a-9f27-6d5a8c1e7b90';
    const log = closeLog(
      {
        ...header,
        author: { id: portal, name: 'Snowy *x*' },
        claimedBy: { id: portal, name: 'Snowy *x*' },
        closedBy: { id: 'system', name: 'the bot' },
      },
      'body',
    );
    const values = log.embeds?.[0]?.toJSON().fields?.map((f) => [f.name, f.value]);
    expect(values).toContainEqual(['Author', 'Snowy \\*x\\* (portal)']);
    expect(values).toContainEqual(['Claimed by', 'Snowy \\*x\\* (portal)']);
    expect(values).toContainEqual(['Closed by', 'the bot']);
    expect(JSON.stringify(values)).not.toContain(portal);
  });

  it('posts a short embed with the file, without pings', () => {
    const log = closeLog({ ...header, claimedBy: { id: 'r5', name: 'Boss' }, reason: 'Done *now*' }, 'body');
    expect(log.allowedMentions).toEqual({ parse: [] });
    const embed = log.embeds?.[0]?.toJSON();
    expect(embed?.title).toBe(s.logTitle('ticket-0042-support'));
    expect(embed?.fields?.map((f) => [f.name, f.value])).toEqual([
      ['Author', '<@u1>'],
      ['Alliance', 'ELM'],
      ['Opened', `<t:${header.openedAt.getTime() / 1000}:f>`],
      ['Claimed by', '<@r5>'],
      ['Closed by', '<@r4>'],
      ['Reason', 'Done \\*now\\*'],
    ]);
    const file = log.files?.[0];
    expect(file).toBeInstanceOf(AttachmentBuilder);
    expect(file?.name).toBe('ticket-0042-support.txt');
    expect((file?.attachment as Buffer).toString('utf8')).toBe('body');
  });
});
