import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessagePayloadLike } from '../../../src/core/gateway/types.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { ticketsStrings as s } from '../../../src/modules/tickets/strings.ts';
import { renderTranscript, type TranscriptHeader } from '../../../src/modules/tickets/transcript.ts';
import { personOf, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { HOUR, NOW, plus, supportInput, ticketsEnv } from '../helpers/ticketsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const supportForm = { type: 'support', topic: 'Nickname', description: 'Hi' } as const;
const CLOSED = plus(NOW, 26 * HOUR);
const fileText = (payload: MessagePayloadLike | undefined) =>
  (payload?.files?.[0]?.attachment as Buffer | undefined)?.toString('utf8') ?? '';

async function setup() {
  const e = await ticketsEnv(db);
  const author = await e.member('m1', e.elm.id, 'R2', '200000001', 'Frosty');
  const r4 = await e.member('r4', e.elm.id, 'R4', '200000004');
  const ticket = await e.tickets.open(author, supportInput, NOW);
  const logs = await e.channel('ticket-logs', null);
  const botLog = await e.channel('bot-log', null);
  return { e, author, r4, ticket, logs, botLog };
}

describe('CloseService', () => {
  it('names the bot in the transcript of a ticket it closed (no closer)', async () => {
    const { e, ticket } = await setup();
    const header: TranscriptHeader = {
      name: 'ticket-0001-support',
      type: 'support',
      author: await e.close.person(ticket.authorId),
      allianceTag: null,
      openedAt: NOW,
      claimedBy: null,
      closedBy: await e.close.person(null),
      closedAt: CLOSED,
      reason: 'channel deleted by hand',
      form: ticket.form,
      flags: [],
      cardMessageId: ticket.cardMessageId,
      reported: null,
    };
    expect(renderTranscript(header, { messages: [], truncated: false })).toContain(
      'Closed by: the bot (system)',
    );
  });

  it('closes the ticket of a person without Discord with no DM and names them by nickname', async () => {
    const { e, r4, logs } = await setup();
    const portal = await e.portalMember('portal-author', e.elm.id, 'Snowy');
    const created = await e.ticketRepo.create(
      { type: 'support', authorId: portal.id, allianceId: e.elm.id, form: supportForm, now: NOW },
      async (id) => ({
        channelId: await e.gw.createChannel({
          name: `ticket-${id}`,
          type: 'text',
          parentId: e.category,
          overwrites: [],
        }),
        cardMessageId: 'card-portal',
      }),
    );
    if (created.kind !== 'created') throw new Error('duplicate');
    const sendDm = vi.spyOn(e.gw, 'sendDm');
    await expect(e.close.close(r4, created.ticket.id, 'Solved', CLOSED)).resolves.toEqual({
      channelDeleted: true,
    });
    // The person is not in the server: no DM went anywhere.
    // The only DM the close could send is the author's: none was attempted, to any id.
    expect(sendDm).not.toHaveBeenCalled();
    const text = fileText(e.posts(logs).at(-1)?.payload);
    expect(text).toContain(`Author: Snowy (portal)`);
    expect(await e.ticketRepo.get(created.ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: testIdentity('r4'),
    });
  });

  it('saves the transcript with the users texts and files, DMs the author and deletes the channel', async () => {
    const { e, r4, ticket, logs } = await setup();
    await e.tickets.claim(r4, ticket.id);
    e.at(plus(NOW, HOUR));
    e.gw.userMessage(ticket.channelId, 'm1', 'My nickname is wrong', ['proof.png', 'log.pdf']);
    e.gw.userMessage(ticket.channelId, 'r4', 'Fixed, check now');
    expect(await e.close.close(r4, ticket.id, ' Solved ', CLOSED)).toEqual({ channelDeleted: true });

    const [log] = e.posts(logs);
    const text = fileText(log?.payload);
    expect(log?.payload.files?.[0]?.name).toBe('ticket-0001-support.txt');
    expect(log?.payload.allowedMentions).toEqual({ parse: [] });
    expect(text).toContain('Author: Frosty (m1)');
    expect(text).toContain('Claimed by: r4 (r4)');
    expect(text).toContain('Reason: Solved');
    expect(text).toContain('Topic: Nickname');
    expect(text).toContain(
      '[2026-12-01 11:00 UTC] Frosty (m1): My nickname is wrong [attachments: proof.png, log.pdf]',
    );
    expect(text).toContain('[2026-12-01 11:00 UTC] r4 (r4): Fixed, check now');

    expect(e.gw.dms.at(-1)).toEqual({
      userId: 'm1',
      payload: { content: s.dmClosed('ticket-0001-support', 'r4', 'Solved'), allowedMentions: { parse: [] } },
    });
    expect(e.gw.channels.has(ticket.channelId)).toBe(false);
    expect(await e.ticketRepo.get(ticket.id)).toMatchObject({
      status: 'closed',
      closedBy: testIdentity('r4'),
      closeReason: 'Solved',
      closedAt: CLOSED,
      transcriptMessageId: log?.id,
    });
    expect(e.posted.at(-1)).toContain('ticket.close');
  });

  it('keeps report transcripts out of #ticket-logs', async () => {
    const { e, author, logs, botLog } = await setup();
    const report = await e.tickets.open(author, { type: 'report', reportedUserId: 'r4', what: 'Rude' }, NOW);
    await e.close.close(e.admin, report.id, 'Warned', CLOSED);
    expect(e.posts(logs)).toEqual([]);
    expect(e.posts(botLog).some((p) => p.payload.files?.[0]?.name === 'ticket-0002-report.txt')).toBe(true);
  });

  it('writes the form in the transcript as it was typed, not as the card shows it', async () => {
    const { e, author, botLog } = await setup();
    const what = 'He wrote **stop** and_more\n> [see](https://e.vil)';
    const report = await e.tickets.open(author, { type: 'report', reportedUserId: 'r4', what }, NOW);
    await e.close.close(e.admin, report.id, 'Warned', CLOSED);
    const log = e.posts(botLog).find((p) => p.payload.files?.[0]?.name === 'ticket-0002-report.txt');
    const text = fileText(log?.payload);
    expect(text).toContain(
      'Reported user: r4\nWhat happened?: He wrote **stop** and_more\n    > [see](https://e.vil)\n',
    );
    expect(text).not.toContain('\\');
  });

  it('writes the warnings of the card in the transcript of a closed application', async () => {
    const { e, logs } = await setup();
    e.provider.add({ fid: '123456789', nickname: 'FrostyChief', allianceTag: 'ZZZ' });
    const applicant = await e.guest('g1', 'Frosty');
    const application = await e.tickets.open(
      applicant,
      { type: 'application', allianceId: e.elm.id, fid: '123456789', furnace: 'F25', why: 'Bears' },
      NOW,
    );
    await e.close.close(e.admin, application.id, 'Declined', CLOSED);
    const log = e.posts(logs).find((p) => p.payload.files?.[0]?.name === 'ticket-0002-application.txt');
    const text = fileText(log?.payload);
    expect(text).toContain(membersStrings.flagOtherAlliance('ZZZ'));
    expect(text).not.toContain('No warnings');
  });

  it('puts diplomacy and Guest support transcripts in #bot-log, not in #ticket-logs', async () => {
    const { e, logs, botLog } = await setup();
    e.gw.addMember('d1', { roleIds: [await e.role('diplomat', null)] });
    const diplomacy = await e.tickets.open(
      actorOf(0, null, 'd1'),
      { type: 'diplomacy', allianceState: 'XYZ 99', topic: 'NAP', message: 'Hi' },
      NOW,
    );
    const guestSupport = await e.tickets.open(await e.guest('g1'), supportInput, NOW);
    await e.close.close(e.admin, diplomacy.id, 'Done', CLOSED);
    await e.close.close(e.admin, guestSupport.id, 'Done', CLOSED);
    expect(e.posts(logs)).toEqual([]);
    const names = e.posts(botLog).map((p) => p.payload.files?.[0]?.name);
    expect(names).toContain('ticket-0002-diplomacy.txt');
    expect(names).toContain('ticket-0003-support.txt');
  });

  it('lets the author close, and nobody outside the ticket', async () => {
    const { e, author, ticket } = await setup();
    const abcR5 = await e.member('abc-r5', e.abc.id, 'R5', '200000006');
    await expect(e.close.close(abcR5, ticket.id, 'x', CLOSED)).rejects.toThrow(coreStrings.noPermission);
    e.gw.addMember('u9');
    await e.tickets.addUser(e.admin, ticket.id, personOf('u9'));
    await expect(e.close.close(actorOf(0, null, 'u9'), ticket.id, 'x', CLOSED)).rejects.toThrow(
      coreStrings.noPermission,
    );
    await expect(e.close.close(author, ticket.id, 'All good', CLOSED)).resolves.toEqual({
      channelDeleted: true,
    });
    expect(e.gw.dms.at(-1)?.payload.content).toBe(s.dmClosed('ticket-0001-support', 'Frosty', 'All good'));
  });

  it('writes one transcript when Close is clicked twice', async () => {
    const { e, r4, ticket, logs } = await setup();
    const results = await Promise.allSettled([
      e.close.close(r4, ticket.id, 'Solved', CLOSED),
      e.close.close(r4, ticket.id, 'Solved', CLOSED),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.reason).toHaveProperty('message', s.closeInProgress);
    expect(e.posts(logs)).toHaveLength(1);
  });

  it('keeps the ticket open and its channel when the transcript cannot be saved', async () => {
    const { e, r4, ticket, logs } = await setup();
    e.gw.failOn = 'fetchMessages';
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).rejects.toThrow(s.transcriptFailed);
    e.gw.failOn = 'sendMessage';
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).rejects.toThrow(s.transcriptFailed);
    expect((await e.ticketRepo.get(ticket.id))?.status).toBe('open');
    expect(e.gw.channels.has(ticket.channelId)).toBe(true);
    expect(e.posts(logs)).toEqual([]);
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).resolves.toEqual({ channelDeleted: true });
  });

  it('opens the ticket again, keeps its channel and takes the transcript back when the close cannot be saved', async () => {
    const { e, r4, ticket, logs } = await setup();
    const dms = e.gw.dms.length;
    vi.spyOn(e.ticketRepo, 'finishClose').mockRejectedValueOnce(new Error('connection reset'));
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).rejects.toThrow(s.closeFailed);
    expect((await e.ticketRepo.get(ticket.id))?.status).toBe('open');
    expect(e.gw.channels.has(ticket.channelId)).toBe(true);
    expect(e.gw.dms).toHaveLength(dms);
    expect(e.posted.filter((line) => line.includes('ticket.close'))).toEqual([]);
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).resolves.toEqual({ channelDeleted: true });
    // One transcript per ticket: the one of the close that failed is gone.
    expect(e.posts(logs)).toHaveLength(1);
    expect((await e.ticketRepo.get(ticket.id))?.transcriptMessageId).toBe(e.posts(logs)[0]?.id);
  });

  it('keeps the transcript of a close that failed when the ticket cannot be read again', async () => {
    const { e, r4, ticket, logs } = await setup();
    // The database goes down while the close is saved, and stays down for the next read.
    let down = false;
    vi.spyOn(e.ticketRepo, 'finishClose').mockImplementationOnce(async () => {
      down = true;
      throw new Error('connection reset');
    });
    const get = e.ticketRepo.get.bind(e.ticketRepo);
    vi.spyOn(e.ticketRepo, 'get').mockImplementation(async (id) => {
      if (!down) return get(id);
      down = false;
      throw new Error('connection reset');
    });
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).rejects.toThrow(s.closeFailed);
    // The close may be saved after all: its transcript stays.
    expect(e.posts(logs)).toHaveLength(1);
    expect((await get(ticket.id))?.status).toBe('open');
  });

  it('goes on with a close saved before its error: DM, channel deleted, audit', async () => {
    const { e, r4, ticket, logs } = await setup();
    const dms = e.gw.dms.length;
    const finishClose = e.ticketRepo.finishClose.bind(e.ticketRepo);
    vi.spyOn(e.ticketRepo, 'finishClose').mockImplementationOnce(async (id, record) => {
      // The database saved the close, then the answer was lost.
      await finishClose(id, record);
      throw new Error('connection reset');
    });
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).resolves.toEqual({ channelDeleted: true });
    expect(await e.ticketRepo.get(ticket.id)).toMatchObject({
      status: 'closed',
      transcriptMessageId: e.posts(logs)[0]?.id,
    });
    expect(e.gw.channels.has(ticket.channelId)).toBe(false);
    expect(e.gw.dms).toHaveLength(dms + 1);
    expect(e.posted.filter((line) => line.includes('ticket.close'))).toHaveLength(1);
  });

  it('sends no DM and keeps the channel when the ticket was closed meanwhile', async () => {
    const { e, r4, ticket } = await setup();
    const dms = e.gw.dms.length;
    const finishClose = e.ticketRepo.finishClose.bind(e.ticketRepo);
    vi.spyOn(e.ticketRepo, 'finishClose').mockImplementationOnce(async (id, record) => {
      // Closed first by someone else, as the cleanup of a ticket without its channel does.
      await finishClose(id, { ...record, closedBy: null, transcriptMessageId: null });
      return finishClose(id, record);
    });
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).rejects.toThrow(s.ticketClosed);
    expect(e.gw.dms).toHaveLength(dms);
    expect(e.gw.channels.has(ticket.channelId)).toBe(true);
    expect(await e.ticketRepo.get(ticket.id)).toMatchObject({ status: 'closed', closedBy: null });
  });

  it('closes even when the audit cannot be saved', async () => {
    const { e, r4, ticket } = await setup();
    vi.spyOn(e.audit, 'record').mockRejectedValueOnce(new Error('connection reset'));
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).resolves.toEqual({ channelDeleted: true });
    expect((await e.ticketRepo.get(ticket.id))?.status).toBe('closed');
    expect(e.gw.channels.has(ticket.channelId)).toBe(false);
  });

  it('closes even when the author does not accept DMs or the channel cannot be deleted', async () => {
    const { e, r4, ticket } = await setup();
    const m1 = e.gw.members.get('m1');
    if (m1) m1.dmOpen = false;
    e.gw.failOn = 'deleteChannel';
    expect(await e.close.close(r4, ticket.id, 'Solved', CLOSED)).toEqual({ channelDeleted: false });
    expect((await e.ticketRepo.get(ticket.id))?.status).toBe('closed');
  });

  it('keeps the ticket open when the closer cannot be looked up', async () => {
    const { e, r4, ticket } = await setup();
    e.gw.failOn = 'getMember';
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).rejects.toThrow(
      'simulated getMember failure',
    );
    expect((await e.ticketRepo.get(ticket.id))?.status).toBe('open');
    expect(e.gw.channels.has(ticket.channelId)).toBe(true);
    await expect(e.close.close(r4, ticket.id, 'Solved', CLOSED)).resolves.toEqual({ channelDeleted: true });
  });

  it('asks for a reason of 1 to 500 characters', async () => {
    const { e, r4, ticket } = await setup();
    await expect(e.close.close(r4, ticket.id, '   ', CLOSED)).rejects.toThrow(s.invalidReason);
    await expect(e.close.close(r4, ticket.id, 'x'.repeat(501), CLOSED)).rejects.toThrow(s.invalidReason);
    expect((await e.ticketRepo.get(ticket.id))?.status).toBe('open');
  });
});
