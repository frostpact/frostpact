import { EmbedBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { PanelRegistry } from '../../../src/core/panels.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { createEventsModule } from '../../../src/modules/events/index.ts';
import { customIdsOf } from '../../fakes/payload.ts';

function context(configDir = 'config') {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const panels = new PanelRegistry();
  panels.defineHeader('staff', () => new EmbedBuilder().setTitle('staff'));
  panels.defineHeader('admin', () => new EmbedBuilder().setTitle('admin'));
  const scheduler = { register: vi.fn(), registerRecurring: vi.fn(), enqueue: vi.fn(async () => undefined) };
  const notReady = () => {
    throw new Error('not ready');
  };
  const userData = new UserDataRegistry();
  const ctx = {
    config: { configDir, guildId: 'guild-1' },
    db: {},
    logger,
    router: new InteractionRouter(logger),
    scheduler,
    sessions: {},
    panels,
    audit: {},
    managed: {},
    actors: {},
    setup: {},
    alliances: {},
    userData,
    gateway: notReady,
    guild: notReady,
  } as unknown as ModuleContext;
  return { ctx, panels, scheduler, userData };
}

describe('events module', () => {
  it('adds New event and Events to the staff and admin panels, and registers its jobs', async () => {
    const { ctx, panels, scheduler, userData } = context();
    const events = createEventsModule();
    events.register(ctx);
    expect(customIdsOf(await panels.render('staff', { allianceId: 3 }))).toEqual([
      'events:new:v1:3',
      'events:list:v1:3',
    ]);
    expect(customIdsOf(await panels.render('admin', { allianceId: null }))).toEqual([
      'events:new:v1:none',
      'events:list:v1:none',
    ]);
    expect(scheduler.register.mock.calls.map((c) => c[0])).toEqual([
      'events.post_occurrence',
      'events.remind',
      'events.cleanup',
    ]);
    expect(events.commands.map((c) => c.name)).toEqual(['event']);
    expect(() => userData.onErase('events', async () => undefined)).toThrow(/Duplicate/);
  });

  it('does not start without the event catalog', () => {
    const { ctx } = context('/nonexistent');
    expect(() => createEventsModule().register(ctx)).toThrow(/event-presets\.yaml/);
  });
});
