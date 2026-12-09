import { EventEmitter } from 'node:events';
import { Events, type Client } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import {
  foreignGuildStrings as s,
  leaveForeignGuilds,
  leaveIfForeign,
  watchForeignGuilds,
} from '../../../src/core/foreignGuilds.ts';
import type { Logger } from '../../../src/core/logger.ts';

const OWN = '123456789012345678';
const OTHER = '223456789012345678';

function setup() {
  const logger = { warn: vi.fn(), error: vi.fn() };
  const notify = vi.fn(async () => true);
  return { logger, notify, deps: { guildId: OWN, logger: logger as unknown as Logger, notify } };
}

const guild = (id: string, leave: () => Promise<unknown> = async () => undefined) => ({
  id,
  leave: vi.fn(leave),
});

describe('servers other than GUILD_ID', () => {
  it('leaves one, logs it with its ID and says it in #bot-log', async () => {
    const { logger, notify, deps } = setup();
    const other = guild(OTHER);
    expect(await leaveIfForeign(other, deps)).toBe(true);
    expect(other.leave).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith({ guildId: OTHER }, 'left a server other than GUILD_ID');
    expect(notify).toHaveBeenCalledWith(s.left(OTHER));
    expect(s.left(OTHER)).toBe(
      `⚠️ The bot was added to another server (ID ${OTHER}) and left it: an installation serves one server.`,
    );
  });

  it('never leaves its own server', async () => {
    const { logger, notify, deps } = setup();
    const own = guild(OWN);
    expect(await leaveIfForeign(own, deps)).toBe(false);
    expect(own.leave).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('logs a server it could not leave, and goes on', async () => {
    const { logger, notify, deps } = setup();
    const stuck = guild(OTHER, async () => {
      throw new Error('Missing Access');
    });
    expect(await leaveIfForeign(stuck, deps)).toBe(false);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ guildId: OTHER }),
      'could not leave a server other than GUILD_ID',
    );
    expect(notify).not.toHaveBeenCalled();
  });

  it('at the start, leaves every server of the cache but its own', async () => {
    const { deps } = setup();
    const guilds = [guild(OWN), guild(OTHER), guild('323456789012345678')];
    expect(await leaveForeignGuilds(guilds, deps)).toBe(2);
    expect(guilds.map((g) => g.leave.mock.calls.length)).toEqual([0, 1, 1]);
  });

  it('leaves a server as soon as it is added to it, and ignores its own', async () => {
    const { deps } = setup();
    const client = new EventEmitter();
    watchForeignGuilds(client as unknown as Client, deps);
    const own = guild(OWN);
    const other = guild(OTHER);
    client.emit(Events.GuildCreate, own);
    client.emit(Events.GuildCreate, other);
    await vi.waitFor(() => expect(other.leave).toHaveBeenCalledTimes(1));
    expect(own.leave).not.toHaveBeenCalled();
  });
});
