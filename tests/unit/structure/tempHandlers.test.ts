import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { unix } from '../../../src/modules/structure/duration.ts';
import { registerTempHandlers } from '../../../src/modules/structure/handlers/temp.ts';
import { structureStrings } from '../../../src/modules/structure/strings.ts';
import type { TempService } from '../../../src/modules/structure/tempService.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { testIdentity } from '../../helpers/people.ts';

const actor: Actor = {
  identityId: testIdentity('u'),
  discordUserId: 'u',
  isAdmin: false,
  isModerator: false,
  allianceId: 1,
  level: 4,
};
const expiresAt = new Date('2026-12-01T00:00:00Z');

function setup() {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const extend = vi.fn(async () => expiresAt);
  const ctx = {
    router,
    actors: { fromInteraction: vi.fn(async () => actor) },
    scheduler: { register: vi.fn() },
  } as unknown as ModuleContext;
  registerTempHandlers(ctx, {
    extend,
    handleWarning: vi.fn(),
    handleArchive: vi.fn(),
  } as unknown as TempService);
  return { router, extend };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;

describe('temp-extend button', () => {
  it('defers before extending', async () => {
    const { router, extend } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'button',
      customId: 'structure:temp-extend:v1:123:3',
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(extend).toHaveBeenCalledWith(actor, '123', 3);
    expect(contentOf(calls[1]?.payload)).toBe(structureStrings.tempExtended(unix(expiresAt)));
  });

  it('refuses extensions the buttons never offer', async () => {
    const { router, extend } = setup();
    for (const days of ['2', '30', '-1', 'x']) {
      const { interaction, calls } = fakeInteraction({
        kind: 'button',
        customId: `structure:temp-extend:v1:123:${days}`,
      });
      await router.dispatch(interaction);
      expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
      expect(contentOf(calls[1]?.payload)).toBe(structureStrings.invalidExtension);
    }
    expect(extend).not.toHaveBeenCalled();
  });
});
