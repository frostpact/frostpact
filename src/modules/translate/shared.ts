import type { ModuleContext } from '../../core/module.ts';
import { createTranslateDeps, type TranslateDeps } from './deps.ts';
import { TranslateService } from './translateService.ts';

const built = new WeakMap<ModuleContext, { deps: TranslateDeps; service: TranslateService }>();

/**
 * One translation service per process: the translate module and the chat of the portal
 * share the client of the translator and the settings read at startup. Whoever asks first builds it.
 */
export function translateParts(ctx: ModuleContext): { deps: TranslateDeps; service: TranslateService } {
  const known = built.get(ctx);
  if (known) return known;
  const deps = createTranslateDeps(ctx);
  const parts = { deps, service: new TranslateService(deps) };
  built.set(ctx, parts);
  return parts;
}
