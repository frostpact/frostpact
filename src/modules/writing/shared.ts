import type { ModuleContext } from '../../core/module.ts';
import { createWritingDeps } from './deps.ts';
import { WritingService, type WritingDeps } from './writingService.ts';

const built = new WeakMap<ModuleContext, { deps: WritingDeps; service: WritingService }>();

/** One writing service per process: /draft and the portal share the client, the limits and the alerts. */
export function writingParts(ctx: ModuleContext): { deps: WritingDeps; service: WritingService } {
  const known = built.get(ctx);
  if (known) return known;
  const deps = createWritingDeps(ctx);
  const parts = { deps, service: new WritingService(deps) };
  built.set(ctx, parts);
  return parts;
}
