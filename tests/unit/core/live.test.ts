import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { testIdentity } from '../../helpers/people.ts';
import {
  LiveBus,
  type AuditLiveEvent,
  type ChatLiveEvent,
  type NoticeLiveEvent,
} from '../../../src/core/live.ts';

const event: AuditLiveEvent = { kind: 'audit', action: 'member.rank', allianceId: null };

describe('LiveBus', () => {
  it('names a forum event in the warning of a listener that throws', () => {
    const logger = pino({ level: 'silent' });
    const warn = vi.spyOn(logger, 'warn');
    const bus = new LiveBus(logger);
    bus.subscribe(() => {
      throw new Error('broken tab');
    });
    bus.publish({ kind: 'forum', forumId: '1200000000000000001' });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'forum', action: 'forum' }),
      'live listener failed',
    );
  });

  it('delivers each event to every listener until it unsubscribes', () => {
    const bus = new LiveBus(pino({ level: 'silent' }));
    const a = vi.fn();
    const b = vi.fn();
    const stopA = bus.subscribe(a);
    bus.subscribe(b);
    bus.publish(event);
    stopA();
    bus.publish({ ...event, action: 'event.edit' });
    expect(a.mock.calls).toEqual([[event]]);
    expect(b.mock.calls.map(([e]) => (e as AuditLiveEvent).action)).toEqual(['member.rank', 'event.edit']);
    expect(bus.size()).toBe(1);
  });

  it('logs a listener that throws and still reaches the others', () => {
    const logger = pino({ level: 'silent' });
    const warn = vi.spyOn(logger, 'warn');
    const bus = new LiveBus(logger);
    const after = vi.fn();
    bus.subscribe(() => {
      throw new Error('broken tab');
    });
    bus.subscribe(after);
    expect(() => bus.publish(event)).not.toThrow();
    expect(after).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'member.rank' }),
      'live listener failed',
    );
  });

  it('delivers a chat event to the listeners like an audit one, and logs it by its type', () => {
    const logger = pino({ level: 'silent' });
    const warn = vi.spyOn(logger, 'warn');
    const bus = new LiveBus(logger);
    const chat: ChatLiveEvent = { kind: 'chat', type: 'edit', channelId: 'c1', messageId: 7, onlyFor: null };
    const seen = vi.fn();
    bus.subscribe(seen);
    bus.subscribe(() => {
      throw new Error('broken');
    });
    bus.publish(chat);
    expect(seen.mock.calls).toEqual([[chat]]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'chat', action: 'edit' }),
      'live listener failed',
    );
  });

  it('logs a listener that throws on a notice event with kind notice', () => {
    const logger = pino({ level: 'silent' });
    const warn = vi.spyOn(logger, 'warn');
    const bus = new LiveBus(logger);
    const notice: NoticeLiveEvent = { kind: 'notice', identityId: testIdentity('sasha'), notificationId: 3 };
    bus.subscribe(() => {
      throw new Error('broken');
    });
    expect(() => bus.publish(notice)).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'notice', action: 'notice' }),
      'live listener failed',
    );
  });
});
