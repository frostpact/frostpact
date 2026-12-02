import type { Db } from '../../../src/core/db/client.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import type { TranslateDeps } from '../../../src/modules/translate/deps.ts';
import { loadTranslateConfig } from '../../../src/modules/translate/translateConfig.ts';
import { TranslateRepo } from '../../../src/modules/translate/translateRepo.ts';
import { TranslateService } from '../../../src/modules/translate/translateService.ts';
import { FakeTranslator } from '../../fakes/fakeTranslator.ts';
import { structureEnv } from './structureEnv.ts';

export const MINUTE = 60_000;
export const DAY = 86_400_000;
export const NOW = new Date('2026-12-01T10:00:00Z');
export const plus = (at: Date, ms: number) => new Date(at.getTime() + ms);

/** The template server on a fake gateway (#bot-log in `posted`), a fake translator and a clock the tests move. */
export async function translateEnv(db: Db, over: Partial<TranslateDeps> = {}) {
  const e = await structureEnv(db);
  const repo = new TranslateRepo(db);
  const translator = new FakeTranslator();
  const clock = { now: NOW };
  const scheduler = new Scheduler(db, e.logger);
  const deps: TranslateDeps = {
    repo,
    translator,
    gateway: () => e.gw,
    audit: e.audit,
    scheduler,
    logger: e.logger,
    flags: loadTranslateConfig('config').flags,
    budgetUsd: 20,
    limitPerHour: 30,
    publicTtlMin: 10,
    clock: () => clock.now,
    ...over,
  };
  const channelId = (await e.setup.channelId('general', null)) ?? '';
  return { ...e, repo, translator, clock, scheduler, deps, service: new TranslateService(deps), channelId };
}
