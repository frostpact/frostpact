import { GatewayIntentBits, Partials } from 'discord.js';
import { describe, expect, it } from 'vitest';
import type { ModuleContext } from '../../src/core/module.ts';
import { selectModules } from '../../src/modules/index.ts';

describe('selectModules', () => {
  it('builds the requested modules', () => {
    const [structure] = selectModules(['structure']);
    expect(structure?.name).toBe('structure');
    expect(structure?.commands.map((c) => c.name)).toEqual(expect.arrayContaining(['setup', 'alliance']));
  });
  it('builds the members module with its commands', () => {
    const [structure, members] = selectModules(['structure', 'members']);
    expect(structure?.name).toBe('structure');
    expect(members?.name).toBe('members');
    expect(members?.commands.map((c) => c.name)).toEqual(['profile', 'account', 'unregister', 'member']);
  });
  it('builds the events module with its command', () => {
    const [, , events] = selectModules(['structure', 'members', 'events']);
    expect(events?.name).toBe('events');
    expect(events?.commands.map((c) => c.name)).toEqual(['event']);
  });
  it('builds the tickets module with its command', () => {
    const [, , , tickets] = selectModules(['structure', 'members', 'events', 'tickets']);
    expect(tickets?.name).toBe('tickets');
    expect(tickets?.commands.map((c) => c.name)).toEqual(['ticket']);
  });

  it('builds the suggestions module with its command', () => {
    const [, , , , suggestions] = selectModules(['structure', 'members', 'events', 'tickets', 'suggestions']);
    expect(suggestions?.name).toBe('suggestions');
    expect(suggestions?.commands.map((c) => c.name)).toEqual(['suggestion']);
  });

  it('builds the giftcodes module with its command', () => {
    const modules = selectModules(['structure', 'members', 'events', 'tickets', 'suggestions', 'giftcodes']);
    expect(modules.at(-1)?.name).toBe('giftcodes');
    expect(modules.at(-1)?.commands.map((c) => c.name)).toEqual(['giftcode']);
  });

  it('builds the translate module with its commands', () => {
    const modules = selectModules(['structure', 'translate']);
    expect(modules.at(-1)?.name).toBe('translate');
    expect(modules.at(-1)?.commands.map((c) => c.name)).toEqual(['Translate to my language', 'translate']);
  });

  it('builds the writing module', () => {
    const modules = selectModules(['structure', 'writing']);
    expect(modules.at(-1)?.name).toBe('writing');
  });

  it('builds the donations module, without commands', () => {
    const modules = selectModules(['structure', 'donations']);
    expect(modules.at(-1)?.name).toBe('donations');
    expect(modules.at(-1)?.commands).toEqual([]);
  });

  it('builds the admin module, without commands, and refuses it without members', () => {
    const modules = selectModules(['structure', 'members', 'admin']);
    expect(modules.at(-1)?.name).toBe('admin');
    expect(modules.at(-1)?.commands).toEqual([]);
    const [, admin] = selectModules(['structure', 'admin']);
    const ctx = { config: { enabledModules: ['structure', 'admin'] } } as unknown as ModuleContext;
    expect(() => admin?.register(ctx)).toThrow('The admin module needs the members module');
  });

  it('rejects unknown module names', () => {
    expect(() => selectModules(['structure', 'nope'])).toThrow(/Unknown module "nope"/);
  });
});

describe('the bridge module', () => {
  it('has no commands, asks for the three intents and the two partials', () => {
    const bridge = selectModules(['structure', 'members', 'bridge']).at(-1);
    expect(bridge?.name).toBe('bridge');
    expect(bridge?.commands).toEqual([]);
    expect(bridge?.intents).toEqual([
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
    ]);
    expect(bridge?.partials).toEqual([Partials.Message, Partials.Reaction]);
  });

  it('refuses to start without the members module', () => {
    const [, bridge] = selectModules(['structure', 'bridge']);
    const ctx = { config: { enabledModules: ['structure', 'bridge'] } } as unknown as ModuleContext;
    expect(() => bridge?.register(ctx)).toThrow(
      'The bridge module needs the members module: add members to ENABLED_MODULES',
    );
  });
});
