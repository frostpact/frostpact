import type { CreditsService } from '../../../src/core/credits/service.ts';
import { AiLedger } from '../../../src/core/ai/ledger.ts';
import type { Db } from '../../../src/core/db/client.ts';
import { WritingDrafts } from '../../../src/modules/writing/drafts.ts';
import { WritingService } from '../../../src/modules/writing/writingService.ts';
import { FakeWriter } from '../../fakes/fakeWriter.ts';
import { aiEnv, WRITING_TEST_DEFAULTS } from './aiEnv.ts';

/** A writing service on the database of the test, with a FakeWriter and the clock of the test. */
export function writingEnv(db: Db, clock: { now: Date }, credits: CreditsService | null = null) {
  const ai = aiEnv(db);
  ai.settings.register('writing', WRITING_TEST_DEFAULTS);
  const writer = new FakeWriter();
  const service = new WritingService({
    writer,
    drafts: new WritingDrafts(db),
    ledger: new AiLedger(db),
    audit: ai.audit,
    logger: ai.logger,
    settings: () => ai.settings.get('writing'),
    clock: () => clock.now,
    stopwatch: () => 0,
    credits,
  });
  return { writer, service, posted: ai.posted };
}
