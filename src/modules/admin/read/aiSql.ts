import { sql } from 'drizzle-orm';
import { aiCalls } from '../../../core/db/schema.ts';

/** A translation served from the cache of the translations: no request reached the model. */
export const fromCache = sql`coalesce((${aiCalls.details}->>'cached')::boolean, false)`;
/** A request the model answered (refused, cut and invalid answers included), not one from the cache. */
export const answered = sql`(${aiCalls.outcome} in ('ok', 'fallback', 'refused', 'truncated', 'invalid') and not ${fromCache})`;
/** A request that reached the API: answered by the model, or failed (`error`). */
export const reachedApi = sql`(${answered} or ${aiCalls.outcome} = 'error')`;
