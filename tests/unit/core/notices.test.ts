import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { Notices, type Notice } from '../../../src/core/notices.ts';
import { testIdentity } from '../../helpers/people.ts';

const notice: Notice = { kind: 'portal.unsilenced', identityId: testIdentity('sasha') };
const logger = () => {
  const l = pino({ level: 'silent' });
  return { l, warn: vi.spyOn(l, 'warn') };
};

describe('Notices', () => {
  it('delivers the same notice to every listener in the order they registered', async () => {
    const { l } = logger();
    const notices = new Notices();
    const seen: string[] = [];
    notices.on('a', async (n) => void seen.push(`a:${n.kind}`));
    notices.on('b', async (n) => void seen.push(`b:${n.kind}`));
    await notices.send(notice, l);
    expect(seen).toEqual(['a:portal.unsilenced', 'b:portal.unsilenced']);
  });

  it('logs a listener that throws with its module and the kind, and still runs the next one', async () => {
    const { l, warn } = logger();
    const notices = new Notices();
    const after = vi.fn(async () => {});
    notices.on('broken', async () => {
      throw new Error('boom');
    });
    notices.on('next', after);
    await expect(notices.send(notice, l)).resolves.toBeUndefined();
    expect(after).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ module: 'broken', kind: 'portal.unsilenced' }),
      'a notice listener failed',
    );
    const data = warn.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(Object.keys(data).sort()).toEqual(['err', 'kind', 'module']);
  });

  it('does nothing without listeners', async () => {
    await expect(new Notices().send(notice, logger().l)).resolves.toBeUndefined();
  });

  it('refuses a second listener for the same module', () => {
    const notices = new Notices();
    notices.on('portal', async () => {});
    expect(() => notices.on('portal', async () => {})).toThrow('Duplicate notice listener: portal');
  });

  it('removes the listener with the function on() returns, and the module can register again', async () => {
    const { l } = logger();
    const notices = new Notices();
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    const off = notices.on('portal', first);
    off();
    await notices.send(notice, l);
    expect(first).not.toHaveBeenCalled();
    notices.on('portal', second);
    await notices.send(notice, l);
    expect(second).toHaveBeenCalledOnce();
  });

  it('hands a ticket.closed to a listener as it was sent', async () => {
    const { l } = logger();
    const notices = new Notices();
    const seen: Notice[] = [];
    notices.on('a', async (n) => void seen.push(n));
    const closed: Notice = {
      kind: 'ticket.closed',
      ticketId: 42,
      channelId: 'c1',
      authorId: testIdentity('sasha'),
      authorHasDiscord: false,
      by: 'Olga',
      reason: 'Solved',
    };
    await notices.send(closed, l);
    expect(seen).toEqual([closed]);
  });
});
