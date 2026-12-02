import { EmbedBuilder } from 'discord.js';
import type { BotModule } from '../../core/module.ts';
import { createSuggestionsDeps } from './deps.ts';
import { registerSuggestionHandlers, suggestionCommands } from './handlers/suggestions.ts';
import { SUGGESTION_COLOR } from './render.ts';
import { suggestionsStrings as s } from './strings.ts';
import { SuggestionService } from './suggestionService.ts';
import { panelButtons } from './ui.ts';

export function createSuggestionsModule(): BotModule {
  return {
    name: 'suggestions',
    commands: suggestionCommands,
    register(ctx) {
      const service = new SuggestionService(createSuggestionsDeps(ctx));
      ctx.panels.defineHeader('suggestions', () =>
        new EmbedBuilder().setTitle(s.panelTitle).setDescription(s.panelBody).setColor(SUGGESTION_COLOR),
      );
      ctx.panels.addButtons('suggestions', 10, () => panelButtons());
      // Delete my data and /unregister (members module) also delete the person's votes.
      ctx.userData.onErase('suggestions', (identityId) => service.eraseVotes(identityId));
      registerSuggestionHandlers(ctx, service);
    },
  };
}
