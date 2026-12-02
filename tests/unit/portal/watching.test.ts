import { describe, expect, it } from 'vitest';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { ChannelWatch, WATCH_TTL_MS } from '../../../src/modules/portal/push/watching.ts';

const sasha = 'sasha' as IdentityId;
const olga = 'olga' as IdentityId;

describe('ChannelWatch', () => {
  it('counts a channel only while the stream of the session is open', () => {
    let open = true;
    const w = new ChannelWatch(() => open);
    w.set('k1', sasha, 'C1', 0);
    expect(w.watching(sasha, 'C1', 1000)).toBe(true);
    open = false;
    expect(w.watching(sasha, 'C1', 1000)).toBe(false);
  });

  it('is false for another channel and another person', () => {
    const w = new ChannelWatch(() => true);
    w.set('k1', sasha, 'C1', 0);
    expect(w.watching(sasha, 'C2', 1)).toBe(false);
    expect(w.watching(olga, 'C1', 1)).toBe(false);
  });

  it('expires after 90 seconds', () => {
    const w = new ChannelWatch(() => true);
    w.set('k1', sasha, 'C1', 0);
    expect(w.watching(sasha, 'C1', WATCH_TTL_MS - 1)).toBe(true);
    expect(w.watching(sasha, 'C1', WATCH_TTL_MS)).toBe(false);
  });

  it('forgets the channel on null, and follows a session that moves to another channel', () => {
    const w = new ChannelWatch(() => true);
    w.set('k1', sasha, 'C1', 0);
    w.set('k1', sasha, null, 10);
    expect(w.watching(sasha, 'C1', 20)).toBe(false);
    w.set('k1', sasha, 'C1', 30);
    w.set('k1', sasha, 'C2', 40);
    expect(w.watching(sasha, 'C1', 50)).toBe(false);
    expect(w.watching(sasha, 'C2', 50)).toBe(true);
  });

  it('counts a person who watches on one of two sessions', () => {
    const w = new ChannelWatch(() => true);
    w.set('k1', sasha, 'C1', 0);
    w.set('k2', sasha, 'C2', 0);
    expect(w.watching(sasha, 'C1', 1)).toBe(true);
    expect(w.watching(sasha, 'C2', 1)).toBe(true);
  });

  it('does not grow without limit: expired sessions are dropped by the next word', () => {
    const w = new ChannelWatch(() => true);
    for (let i = 0; i < 500; i++) w.set(`k${i}`, sasha, 'C1', i);
    expect(w.size()).toBe(500);
    w.set('late', olga, 'C1', 500 + WATCH_TTL_MS);
    expect(w.size()).toBe(1);
  });

  it('drops the sessions whose stream is closed and whose word is over, even if nobody asks', () => {
    let open = true;
    const w = new ChannelWatch(() => open);
    w.set('k1', sasha, 'C1', 0);
    open = false;
    w.set('k2', olga, 'C2', 1);
    expect(w.size()).toBe(1);
  });
});
