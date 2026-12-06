import type { BotModule } from '../core/module.ts';
import { createAdminModule } from './admin/index.ts';
import { createBridgeModule } from './bridge/index.ts';
import { createDonationsModule } from './donations/index.ts';
import { createEventsModule } from './events/index.ts';
import { createGiftcodesModule } from './giftcodes/index.ts';
import { createMembersModule } from './members/index.ts';
import { createPortalModule } from './portal/index.ts';
import { createStructureModule } from './structure/index.ts';
import { createSuggestionsModule } from './suggestions/index.ts';
import { createTicketsModule } from './tickets/index.ts';
import { createTranslateModule } from './translate/index.ts';
import { createWritingModule } from './writing/index.ts';

export const AVAILABLE_MODULES: Record<string, () => BotModule> = {
  structure: createStructureModule,
  members: createMembersModule,
  events: createEventsModule,
  tickets: createTicketsModule,
  suggestions: createSuggestionsModule,
  giftcodes: createGiftcodesModule,
  translate: createTranslateModule,
  writing: createWritingModule,
  donations: createDonationsModule,
  admin: createAdminModule,
  portal: createPortalModule,
  bridge: createBridgeModule,
};

export function selectModules(names: readonly string[]): BotModule[] {
  return names.map((name) => {
    const factory = AVAILABLE_MODULES[name];
    if (!factory) {
      throw new Error(
        `Unknown module "${name}" in ENABLED_MODULES (available: ${Object.keys(AVAILABLE_MODULES).join(', ')})`,
      );
    }
    return factory();
  });
}
