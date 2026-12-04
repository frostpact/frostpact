import { EventEmitter } from 'node:events';
import { Events, type Client } from 'discord.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '../../../src/core/module.ts';
import { createBridgeModule } from '../../../src/modules/bridge/index.ts';

const { order, state, services } = vi.hoisted(() => {
  const order: string[] = [];
  const state = { loaded: false };
  const services = {
    linked: {
      refresh: async () => {
        order.push('refresh');
        state.loaded = true;
      },
      has: (channelId: string) => state.loaded && channelId === 'ch1',
      place: (_channelId: string) => null,
    },
    outbox: {
      stop: () => void order.push('stop'),
      idle: async () => void order.push('idle'),
      failStuck: async () => (order.push('failStuck'), 0),
    },
    links: {
      dropMissing: async (): Promise<string[]> => (order.push('dropMissing'), []),
      linkOpenTickets: async (): Promise<number> => (order.push('linkOpenTickets'), 0),
      stop: async () => void order.push('linksStop'),
      dropDeleted: async () => undefined,
    },
    forumSync: {
      sync: async () => void order.push('syncForums'),
      stop: () => void order.push('forumsStop'),
      idle: async () => void order.push('forumsIdle'),
      created: async () => undefined,
      updated: async () => undefined,
      settingsChanged: () => undefined,
    },
    inbox: {
      catchUp: async () => void order.push('catchUp'),
      hold: () => void order.push('hold'),
      created: async () => 'saved' as const,
      updated: async () => undefined,
      deleted: vi.fn(async () => undefined),
      reacted: async () => undefined,
    },
  };
  return { order, state, services };
});
vi.mock('../../../src/modules/bridge/services.ts', () => ({ bridgeServices: () => services }));

beforeEach(() => {
  order.length = 0;
  state.loaded = false;
  services.inbox.deleted.mockClear();
});

const ctxWith = (warn: (...args: unknown[]) => void, enabledModules: string[] = []) =>
  ({ logger: { warn }, config: { enabledModules, guildId: 'g1' } }) as unknown as ModuleContext;

describe('bridge module listen', () => {
  it('reads the places before it hears Discord, and holds the inbox until the catch-up', async () => {
    const client = new EventEmitter();
    await createBridgeModule().listen?.(client as unknown as Client, ctxWith(vi.fn()));
    expect(order).toEqual(['refresh', 'hold']);
    // A message deleted on Discord right after the login: the channel is known, the event reaches the inbox.
    client.emit(Events.MessageDelete, { guildId: 'g1', channelId: 'ch1', id: '900' });
    await vi.waitFor(() => expect(services.inbox.deleted).toHaveBeenCalledWith('ch1', ['900']));
  });
});

describe('bridge module onStop', () => {
  it('stops the waits between attempts and the readings of the forums, then waits for what is on its way', async () => {
    await createBridgeModule().onStop?.({} as ModuleContext);
    expect(order).toEqual(['stop', 'forumsStop', 'idle', 'linksStop', 'forumsIdle']);
  });
});

describe('bridge module onReady', () => {
  it('drops the channels deleted while the bot was off before the catch-up', async () => {
    const ctx = ctxWith(vi.fn());
    await createBridgeModule().onReady?.(ctx);
    await vi.waitFor(() => expect(order).toContain('catchUp'));
    expect(order).toEqual(['failStuck', 'dropMissing', 'syncForums', 'catchUp']);
  });

  it('links the open tickets after the drop, only with the portal and the tickets on', async () => {
    await createBridgeModule().onReady?.(ctxWith(vi.fn(), ['portal', 'tickets']));
    await vi.waitFor(() => expect(order).toContain('catchUp'));
    expect(order).toEqual(['failStuck', 'dropMissing', 'syncForums', 'linkOpenTickets', 'catchUp']);

    for (const enabled of [['portal'], ['tickets']]) {
      order.length = 0;
      await createBridgeModule().onReady?.(ctxWith(vi.fn(), enabled));
      await vi.waitFor(() => expect(order).toContain('catchUp'));
      expect(order).not.toContain('linkOpenTickets');
    }
  });

  it('warns and goes on when the link of the open tickets fails', async () => {
    const warn = vi.fn();
    vi.spyOn(services.links, 'linkOpenTickets').mockRejectedValueOnce(new Error('db'));
    await createBridgeModule().onReady?.(ctxWith(warn, ['portal', 'tickets']));
    await vi.waitFor(() => expect(order).toContain('catchUp'));
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.anything(), 'portal tickets: could not link the open tickets'),
    );
  });

  it('warns and goes on when failing the stuck messages fails', async () => {
    const warn = vi.fn();
    const ctx = ctxWith(warn);
    vi.spyOn(services.outbox, 'failStuck').mockRejectedValueOnce(new Error('db'));
    await createBridgeModule().onReady?.(ctx);
    await vi.waitFor(() => expect(order).toContain('catchUp'));
    expect(warn).toHaveBeenCalled();
  });

  it('warns and goes on with the catch-up when the look for deleted channels fails', async () => {
    const warn = vi.fn();
    const ctx = ctxWith(warn);
    const drop = vi.spyOn(services.links, 'dropMissing').mockRejectedValueOnce(new Error('boom'));
    await createBridgeModule().onReady?.(ctx);
    await vi.waitFor(() => expect(order).toContain('catchUp'));
    expect(drop).toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });
});
