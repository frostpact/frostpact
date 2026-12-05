import { describe, expect, it } from 'vitest';
import type { ActivityEntry } from '@api/admin';
import { describe as sentence, groupOf, viaText } from '@admin/pages/activity/ActivityModel';

const entry = (
  action: string,
  details: ActivityEntry['details'] = {},
  actor = { id: '2', name: 'Vik' },
): ActivityEntry => ({
  id: '1',
  at: '2026-11-24T15:00:00.000Z',
  actor,
  action,
  targetText: '@Ana',
  targetMemberId: '3',
  allianceId: '1',
  details,
  via: 'panel',
});

describe('the sentences of Activity', () => {
  it('write the actions on the posts of a forum with the title of the post', () => {
    expect(sentence(entry('portal.forum.post.pin', { title: 'Bear Trap' })).text).toBe(
      'pinned the forum post Bear Trap',
    );
    expect(sentence(entry('portal.forum.post.delete', { title: 'Crazy Joe' })).text).toBe(
      'deleted the forum post Crazy Joe',
    );
    expect(groupOf('portal.forum.post.lock')).toBe('members');
  });

  it('say who did what, the bot without a name', () => {
    expect(sentence(entry('member.rank', { from: 'R1', to: 'R2' }))).toEqual({
      actor: 'Vik',
      text: 'changed @Ana rank from R1 to R2',
      system: false,
    });
    expect(sentence(entry('member.left', {}, { id: 'system', name: 'The bot' }))).toEqual({
      actor: null,
      text: '@Ana left the server',
      system: true,
    });
    expect(sentence(entry('event.attendance', { present: true, event: '🐻 Bear Trap 1 (#4)' })).text).toBe(
      'marked @Ana present at 🐻 Bear Trap 1 (#4)',
    );
    expect(sentence(entry('giftcode.pause', { reason: 'Waiting for the reset' })).text).toBe(
      'paused the gift code queue (Waiting for the reset)',
    );
    expect(sentence(entry('ticket.open')).text).toBe('ticket.open @Ana');
  });

  it('write the new portal actions and where a row came from', () => {
    expect(sentence(entry('portal.link.created')).text).toBe('created a sign-in link to the portal for @Ana');
    expect(sentence(entry('portal.discord.linked')).text).toBe('linked the Discord account of @Ana');
    expect(sentence(entry('portal.sessions.revoked')).text).toBe('signed @Ana out of the portal');
    const chan = { ...entry('portal.channel.link'), targetText: '#elm-chat' };
    expect(sentence(chan).text).toBe('linked #elm-chat to the portal');
    expect(sentence({ ...chan, action: 'portal.channel.unlink' }).text).toBe(
      'unlinked #elm-chat from the portal',
    );
    const sasha = { ...entry('portal.silence'), targetText: 'Sasha' };
    expect(sentence(sasha).text).toBe('silenced Sasha in the portal');
    expect(sentence({ ...sasha, action: 'portal.silence.lifted' }).text).toBe(
      'lifted the silence of Sasha in the portal',
    );
    expect(sentence({ ...sasha, action: 'chat.delete' }).text).toBe(
      'deleted a message of Sasha in the portal chat',
    );
    const ai = { ...entry('ai.settings.update'), targetText: 'translate' };
    expect(sentence(ai).text).toBe('changed the AI settings of the translations');
    expect(sentence({ ...ai, action: 'export.ai_usage', targetText: 'ai-usage.csv' }).text).toBe(
      'exported the AI usage to CSV',
    );
    expect(['panel', 'portal', 'discord'].map((v) => viaText(v as ActivityEntry['via']))).toEqual([
      'via panel',
      'via portal',
      null,
    ]);
    expect(groupOf('portal.link.created')).toBe('members');
    expect(groupOf('chat.delete')).toBe('members');
  });

  it('put an action in the group the server counts it in', () => {
    expect(
      ['member.rank', 'event.skip', 'giftcode.add', 'donations.update', 'alliance.add', 'export.members'].map(
        groupOf,
      ),
    ).toEqual(['members', 'events', 'giftcodes', 'donations', 'alliances', 'system']);
  });
});
