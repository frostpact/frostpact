import { AuditLog } from '../../../src/core/audit.ts';
import { TRANSLATE_EFFORTS, WRITING_EFFORTS, type AiModel } from '../../../src/core/ai/models.ts';
import { AiSettings, type AiFeatureDefaults } from '../../../src/core/ai/settings.ts';
import type { Db } from '../../../src/core/db/client.ts';
import { IdentityRepo } from '../../../src/core/identity/identityRepo.ts';
import { createLogger } from '../../../src/core/logger.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { testIdentity } from '../../helpers/people.ts';

/** The values of the environment of the translations in the tests: the defaults of the bot. */
export const TRANSLATE_TEST_DEFAULTS: AiFeatureDefaults = {
  model: 'claude-haiku-5-5',
  effort: 'low',
  efforts: TRANSLATE_EFFORTS,
  monthlyBudgetUsd: 20,
  userLimitPerHour: 30,
  typicalTokens: { input: 700, output: 300 },
};

/** The values of the environment of the writing help in the tests: the defaults of the bot. */
export const WRITING_TEST_DEFAULTS: AiFeatureDefaults = {
  model: 'claude-sonnet-5-5',
  effort: 'high',
  efforts: WRITING_EFFORTS,
  monthlyBudgetUsd: 10,
  userLimitPerHour: 10,
  typicalTokens: { input: 4000, output: 1500 },
};

export const AI_ADMIN: Actor = {
  identityId: testIdentity('admin'),
  discordUserId: 'admin',
  isAdmin: true,
  isModerator: false,
  allianceId: null,
  level: 0,
};
export const AI_R5: Actor = {
  identityId: testIdentity('r5'),
  discordUserId: 'r5',
  isAdmin: false,
  isModerator: false,
  allianceId: 1,
  level: 5,
};

/** The settings of the AI with the translations registered, #bot-log in `posted`, the warnings in `lines`. */
export function aiEnv(db: Db, opts: { models?: readonly AiModel[] } = {}) {
  const posted: string[] = [];
  const lines: string[] = [];
  const logger = createLogger('warn', { write: (line: string) => void lines.push(line) });
  const audit = new AuditLog(db, async (text) => void posted.push(text), logger, null, new IdentityRepo(db));
  const clock = { now: new Date('2026-12-01T10:00:00Z') };
  const settings = new AiSettings({
    db,
    audit,
    logger,
    now: () => clock.now,
    ...(opts.models !== undefined && { models: opts.models }),
  });
  settings.register('translate', TRANSLATE_TEST_DEFAULTS);
  return { settings, audit, posted, lines, clock, logger };
}
