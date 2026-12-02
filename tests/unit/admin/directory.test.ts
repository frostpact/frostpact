import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../../src/core/logger.ts';
import { MemberDirectory } from '../../../src/modules/admin/directory.ts';
import { FakeGateway } from '../../fakes/fakeGateway.ts';

function setup() {
  const gw = new FakeGateway();
  gw.roles.set('diplomat-role', {
    id: 'diplomat-role',
    name: 'Diplomat',
    position: 2,
    managed: false,
    permissions: 0n,
  });
  gw.addMember('1', { displayName: 'Dax', roleIds: ['diplomat-role'] });
  gw.addMember('2', { displayName: 'Vik' });
  let reads = 0;
  const listMembers = gw.listMembers.bind(gw);
  gw.listMembers = async () => {
    reads++;
    return listMembers();
  };
  const clock = { now: 0 };
  const lines: string[] = [];
  const directory = new MemberDirectory({
    gateway: () => gw,
    diplomatRoleId: async () => 'diplomat-role',
    logger: createLogger('warn', { write: (line: string) => void lines.push(line) }),
    now: () => clock.now,
  });
  /** A read of the server that answers when release() is called, with the members of the moment it started. */
  const gated = () => {
    const counted = gw.listMembers;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    gw.listMembers = async () => {
      const before = await counted();
      await gate;
      return before;
    };
    return {
      release: () => {
        gw.listMembers = counted;
        release();
      },
    };
  };
  return { gw, directory, clock, lines, gated, reads: () => reads };
}

describe('MemberDirectory', () => {
  it('gives names, presence and the Diplomat role of the server members', async () => {
    const { directory } = setup();
    const dir = await directory.snapshot();
    expect([dir.name('1'), dir.name('2'), dir.name('3')]).toEqual(['Dax', 'Vik', null]);
    expect([dir.inServer('1'), dir.inServer('3')]).toEqual([true, false]);
    expect([dir.isDiplomat('1'), dir.isDiplomat('2'), dir.isDiplomat('3')]).toEqual([true, false, false]);
    expect(dir.get('2')?.username).toBe('2');
  });

  it('reads Discord at most once a minute, with one request in flight', async () => {
    const { directory, clock, gw, reads } = setup();
    expect(directory.peek()).toBeNull();
    await Promise.all([directory.snapshot(), directory.snapshot(), directory.snapshot()]);
    expect(reads()).toBe(1);
    gw.addMember('3', { displayName: 'Mira' });
    clock.now = 59_999;
    expect((await directory.snapshot()).name('3')).toBeNull();
    clock.now = 60_000;
    expect((await directory.snapshot()).name('3')).toBe('Mira');
    expect(reads()).toBe(2);
    expect(directory.peek()?.name('3')).toBe('Mira');
  });

  it('searches display names and usernames, starts of names first, without bots', async () => {
    const { directory, gw } = setup();
    gw.addMember('3', { displayName: 'Frostbite', username: 'frostbite_new' });
    gw.addMember('4', { displayName: 'Iñaki Frost', username: 'inaki' });
    gw.addMember('5', { displayName: 'FrostBot', username: 'frostbot', bot: true });
    const dir = await directory.snapshot();
    expect(dir.search('frost', 20).map((m) => m.id)).toEqual(['3', '4']);
    expect(dir.search('INAKI', 20).map((m) => m.id)).toEqual(['4']);
    expect(dir.search('frost', 1).map((m) => m.id)).toEqual(['3']);
    expect(dir.search('  ', 20)).toEqual([]);
  });

  it('lists the Diplomats by display name, accents and case ignored, without bots', async () => {
    const { directory, gw } = setup();
    gw.addMember('3', { displayName: 'Ñandu', roleIds: ['diplomat-role'] });
    gw.addMember('4', { displayName: 'aurora', roleIds: ['diplomat-role'] });
    gw.addMember('5', { displayName: 'Envoy', roleIds: ['diplomat-role'], bot: true });
    gw.addMember('6', { displayName: 'Bea' });
    const dir = await directory.snapshot();
    expect(dir.diplomats().map((m) => m.id)).toEqual(['4', '1', '3']);
    expect(dir.diplomats()[0]).toMatchObject({ displayName: 'aurora', username: '4' });
  });

  it('lists no Diplomat before the setup made the role', async () => {
    const gw = new FakeGateway();
    gw.addMember('1', { displayName: 'Dax', roleIds: ['diplomat-role'] });
    const directory = new MemberDirectory({
      gateway: () => gw,
      diplomatRoleId: async () => null,
      logger: createLogger('warn', { write: () => {} }),
    });
    expect((await directory.snapshot()).diplomats()).toEqual([]);
  });

  it('reads Discord again after invalidate, before the minute is over', async () => {
    const { directory, gw, reads } = setup();
    await directory.snapshot();
    gw.addMember('3', { displayName: 'Mira' });
    directory.invalidate();
    expect(directory.peek()?.name('3')).toBeNull();
    expect((await directory.snapshot()).name('3')).toBe('Mira');
    expect(reads()).toBe(2);
  });

  it('shares the read in flight after invalidate, then reads again: never two reads at once', async () => {
    const { directory, gw, gated, reads } = setup();
    const slow = gated();
    const first = directory.snapshot();
    directory.invalidate();
    const second = directory.snapshot();
    await Promise.resolve();
    expect(reads()).toBe(1);
    // Mira joins after the read started: that read does not see her, the next one does.
    gw.addMember('3', { displayName: 'Mira' });
    slow.release();
    expect((await first).name('3')).toBeNull();
    expect((await second).name('3')).toBeNull();
    expect((await directory.snapshot()).name('3')).toBe('Mira');
    expect(reads()).toBe(2);
  });

  it('reads again after a failed read; without a snapshot the error reaches the caller', async () => {
    const { directory, gw } = setup();
    gw.failOn = 'listMembers';
    await expect(directory.snapshot()).rejects.toThrow(/simulated listMembers failure/);
    expect((await directory.snapshot()).name('1')).toBe('Dax');
  });

  it('gives the last snapshot when a later read fails, with a warning without names', async () => {
    const { directory, gw, clock, lines, reads } = setup();
    await directory.snapshot();
    clock.now = 61_000;
    gw.addMember('3', { displayName: 'Mira' });
    gw.failOn = 'listMembers';
    const dir = await directory.snapshot();
    expect([dir.name('1'), dir.name('3')]).toEqual(['Dax', null]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      level: 40,
      msg: 'could not read the server members: the panel shows the last read',
      reason: 'simulated listMembers failure',
    });
    for (const text of ['Dax', 'Vik', '"1"', '"2"']) expect(lines[0]).not.toContain(text);
    // The read is tried again at the next call.
    expect((await directory.snapshot()).name('3')).toBe('Mira');
    expect(reads()).toBe(3);
  });

  describe('a read of the server that does not answer', () => {
    afterEach(() => vi.useRealTimers());

    it('gives the last snapshot after 8 s, with a warning without names; the read in flight fills the cache', async () => {
      vi.useFakeTimers();
      const { directory, clock, gw, gated, lines, reads } = setup();
      await directory.snapshot();
      clock.now = 61_000;
      gw.addMember('3', { displayName: 'Mira' });
      const slow = gated();
      let late: string | null | undefined;
      void directory.snapshot().then((dir) => {
        late = dir.name('3');
      });
      await vi.advanceTimersByTimeAsync(7_999);
      expect(late).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      // The last read, without Mira: discord.js may wait up to 120 s, the panel does not.
      expect(late).toBeNull();
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toMatchObject({
        level: 40,
        msg: 'the server members did not arrive in time: the panel shows the last read',
      });
      for (const text of ['Dax', 'Vik', 'Mira', '"1"', '"2"', '"3"']) expect(lines[0]).not.toContain(text);
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      expect((await directory.snapshot()).name('3')).toBe('Mira');
      expect(directory.peek()?.name('3')).toBe('Mira');
      expect(reads()).toBe(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('gives the last snapshot at once to the callers after the first one waited 8 s, with one warning', async () => {
      vi.useFakeTimers();
      const { directory, clock, gw, gated, lines, reads } = setup();
      await directory.snapshot();
      clock.now = 61_000;
      gw.addMember('3', { displayName: 'Mira' });
      const slow = gated();
      const first = directory.snapshot();
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await first).name('3')).toBeNull();
      // The read is late: nobody waits for it again, and the log says it once.
      const second = await directory.snapshot();
      const third = await directory.snapshot();
      expect([second.name('3'), third.name('3')]).toEqual([null, null]);
      expect(lines).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(reads()).toBe(2);
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      // Once it ends it fills the cache; the next read that is late warns again.
      expect((await directory.snapshot()).name('3')).toBe('Mira');
      clock.now = 122_000;
      const again = gated();
      const fourth = directory.snapshot();
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await fourth).name('3')).toBe('Mira');
      expect(lines).toHaveLength(2);
      again.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads()).toBe(3);
    });

    it('reads the server again after a read given up for being late fails, without an unhandled rejection', async () => {
      vi.useFakeTimers();
      const { directory, clock, gw, lines, reads } = setup();
      await directory.snapshot();
      clock.now = 61_000;
      const counted = gw.listMembers;
      let fail: () => void = () => {};
      gw.listMembers = async () => {
        await counted();
        await new Promise<void>((_, reject) => {
          fail = () => reject(new Error('simulated listMembers failure'));
        });
        return [];
      };
      const given = directory.snapshot();
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await given).name('1')).toBe('Dax');
      fail();
      await vi.advanceTimersByTimeAsync(0);
      // The failure is caught by the read itself: the last snapshot stays, with a warning.
      expect(lines.map((l) => (JSON.parse(l) as { msg: string }).msg)).toEqual([
        'the server members did not arrive in time: the panel shows the last read',
        'could not read the server members: the panel shows the last read',
      ]);
      gw.listMembers = counted;
      gw.addMember('3', { displayName: 'Mira' });
      expect((await directory.snapshot()).name('3')).toBe('Mira');
      expect(reads()).toBe(3);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('waits for a quick read without a warning and clears its timer', async () => {
      vi.useFakeTimers();
      const { directory, clock, gw, lines } = setup();
      await directory.snapshot();
      clock.now = 61_000;
      gw.addMember('3', { displayName: 'Mira' });
      expect((await directory.snapshot()).name('3')).toBe('Mira');
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(lines).toEqual([]);
    });

    it('waits for the first read of the server as long as it takes: there is no snapshot to give', async () => {
      vi.useFakeTimers();
      const { directory, gated, lines } = setup();
      const slow = gated();
      let first: string | null | undefined;
      void directory.snapshot().then((dir) => {
        first = dir.name('1');
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(first).toBeUndefined();
      slow.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(first).toBe('Dax');
      expect(lines).toEqual([]);
    });
  });

  describe('diplomatChanged', () => {
    it('reads again only that member, with the role the bot just gave or took', async () => {
      const { directory, gw, reads } = setup();
      await directory.snapshot();
      await gw.addRoles('2', ['diplomat-role']);
      gw.members.get('2')!.displayName = 'Vik the Diplomat';
      // discord.js may still hold the member as before the change, until the event of the change arrives.
      const getMember = gw.getMember.bind(gw);
      gw.getMember = async (id) => {
        const m = await getMember(id);
        return m && { ...m, roleIds: m.roleIds.filter((r) => r !== 'diplomat-role') };
      };
      await directory.diplomatChanged('2', true);
      const dir = directory.peek();
      expect([dir?.isDiplomat('2'), dir?.name('2'), dir?.isDiplomat('1')]).toEqual([
        true,
        'Vik the Diplomat',
        true,
      ]);
      expect(dir?.search('the diplomat', 20).map((m) => m.id)).toEqual(['2']);
      await directory.diplomatChanged('1', false);
      expect(directory.peek()?.isDiplomat('1')).toBe(false);
      expect((await directory.snapshot()).isDiplomat('2')).toBe(true);
      expect(reads()).toBe(1);
    });

    it('drops a member who left the server, and does nothing before the first read', async () => {
      const { directory, gw, reads } = setup();
      await directory.diplomatChanged('2', true);
      expect(directory.peek()).toBeNull();
      await directory.snapshot();
      gw.members.delete('2');
      await directory.diplomatChanged('2', false);
      expect(directory.peek()?.inServer('2')).toBe(false);
      expect(reads()).toBe(1);
    });

    it('shows the change on the member of the last read when that member cannot be read, then reads the server', async () => {
      const { directory, gw, lines, reads } = setup();
      await directory.snapshot();
      await gw.addRoles('2', ['diplomat-role']);
      gw.failOn = 'getMember';
      await directory.diplomatChanged('2', true);
      expect(reads()).toBe(1);
      // The role was given: the lists show it at once, with the name of the last read.
      expect([directory.peek()?.isDiplomat('2'), directory.peek()?.name('2')]).toEqual([true, 'Vik']);
      expect(JSON.parse(lines[0]!)).toMatchObject({
        level: 40,
        reason: 'simulated getMember failure',
      });
      expect(lines[0]).not.toContain('Vik');
      expect((await directory.snapshot()).isDiplomat('2')).toBe(true);
      expect(reads()).toBe(2);
      await gw.removeRoles('1', ['diplomat-role']);
      gw.failOn = 'getMember';
      await directory.diplomatChanged('1', false);
      expect(directory.peek()?.isDiplomat('1')).toBe(false);
      await directory.diplomatChanged('9', true);
      expect(directory.peek()?.inServer('9')).toBe(false);
    });

    it('keeps that member over a read of the server that was in flight', async () => {
      const { directory, gw, gated, reads } = setup();
      await directory.snapshot();
      directory.invalidate();
      const slow = gated();
      const inFlight = directory.snapshot();
      await gw.addRoles('2', ['diplomat-role']);
      await directory.diplomatChanged('2', true);
      expect(directory.peek()?.isDiplomat('2')).toBe(true);
      slow.release();
      // The read started before the change: the member read alone after it wins.
      expect((await inFlight).isDiplomat('2')).toBe(true);
      expect(directory.peek()?.isDiplomat('2')).toBe(true);
      expect(reads()).toBe(2);
    });
  });
});
