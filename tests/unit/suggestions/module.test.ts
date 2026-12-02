import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { PanelRegistry } from '../../../src/core/panels.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { createSuggestionsModule } from '../../../src/modules/suggestions/index.ts';
import { suggestionsStrings as s } from '../../../src/modules/suggestions/strings.ts';
import { customIdsOf } from '../../fakes/payload.ts';

function context() {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const panels = new PanelRegistry();
  const userData = new UserDataRegistry();
  const notReady = () => {
    throw new Error('not ready');
  };
  // Without the members module: suggestions need only the core and structure.
  const ctx = {
    config: { enabledModules: ['structure', 'suggestions'], adminRoleId: 'admin' },
    db: {},
    logger,
    router: new InteractionRouter(logger),
    scheduler: {},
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
  return { ctx, panels, userData };
}

describe('suggestions module', () => {
  it('provides the #suggestions panel, the /suggestion command and the eraser of the votes', async () => {
    const { ctx, panels, userData } = context();
    const suggestions = createSuggestionsModule();
    suggestions.register(ctx);
    expect(panels.kinds().has('suggestions')).toBe(true);
    const panel = await panels.render('suggestions', { allianceId: null });
    expect(panel.embeds?.[0]?.toJSON()).toMatchObject({ title: s.panelTitle, description: s.panelBody });
    expect(customIdsOf(panel)).toEqual(['suggestions:new:v1']);
    expect(suggestions.commands.map((c) => c.name)).toEqual(['suggestion']);
    expect(() => userData.onErase('suggestions', async () => undefined)).toThrow(/Duplicate/);
  });
});
