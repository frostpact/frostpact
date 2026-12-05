import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiLedger } from '../../../src/core/ai/ledger.ts';
import { AuditLog } from '../../../src/core/audit.ts';
import { aiCalls, aiUsage, translations } from '../../../src/core/db/schema.ts';
import { IdentityRepo } from '../../../src/core/identity/identityRepo.ts';
import { createLogger } from '../../../src/core/logger.ts';
import { TranslateRepo } from '../../../src/modules/translate/translateRepo.ts';
import { translateStrings as s } from '../../../src/modules/translate/strings.ts';
import type { TranslateRequest } from '../../../src/modules/translate/types.ts';
import { translated, usage } from '../../fakes/fakeTranslator.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { DAY, MINUTE, NOW, plus, translateEnv } from '../helpers/translateEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const U1 = testIdentity('u1');
const U2 = testIdentity('u2');

/** "Translate to my language" on message m1 of `author`, by `who`. */
const menu = (text: string, who = 'reader', messageId = 'm1'): TranslateRequest => ({
  identityId: testIdentity(who),
  mode: 'menu',
  text,
  targetLanguage: 'Italian',
  message: { id: messageId, authorId: testIdentity('author') },
});

/** The database fails when the spending or the translation of a call is saved. */
class NoSavesRepo extends TranslateRepo {
  override async keep(): Promise<void> {
    throw new Error('database down');
  }
}

/** The database fails when the row of a request is saved. */
class NoSavesLedger extends AiLedger {
  override async record(): Promise<never> {
    throw new Error('database down');
  }
}

const command = (text: string, who = 'diplomat'): TranslateRequest => ({
  identityId: testIdentity(who),
  mode: 'command',
  text,
  targetLanguage: 'German',
});

describe('TranslateService', () => {
  it('translates a message once: asking again, by anyone, does not call the model', async () => {
    const { service, translator, ledger } = await translateEnv(db);
    expect(await service.translate(menu('¡Rally a las 20:00!'))).toEqual({
      kind: 'translated',
      text: '[Italian] ¡Rally a las 20:00!',
      sourceLanguage: 'Spanish',
      cached: false,
    });
    expect(await service.translate(menu('¡Rally a las 20:00!', 'someone-else'))).toEqual({
      kind: 'translated',
      text: '[Italian] ¡Rally a las 20:00!',
      sourceLanguage: 'Spanish',
      cached: true,
    });
    expect(translator.requests).toEqual([{ text: '¡Rally a las 20:00!', targetLanguage: 'Italian' }]);
    expect(await ledger.usage('2026-12-01', 'translate')).toMatchObject({
      inputTokens: 900,
      outputTokens: 100,
      costUsd: 0.0002,
    });
    expect(await db.select().from(translations)).toEqual([
      expect.objectContaining({
        messageId: 'm1',
        targetLang: 'Italian',
        authorId: testIdentity('author'),
        sourceLang: 'Spanish',
      }),
    ]);
  });

  it('translates an edited message again', async () => {
    const { service, translator } = await translateEnv(db);
    await service.translate(menu('Hola'));
    expect(await service.translate(menu('Hola a todos'))).toMatchObject({
      kind: 'translated',
      cached: false,
    });
    expect(translator.requests).toHaveLength(2);
  });

  it('answers "nothing to translate" without a call for messages without words', async () => {
    const { service, translator, repo } = await translateEnv(db);
    for (const text of ['', '<@123456789012345678> 👍', 'https://example.com', '<:wos_bear:1> 20:00']) {
      expect(await service.translate(menu(text))).toEqual({ kind: 'nothing' });
    }
    expect(translator.requests).toEqual([]);
    expect(await repo.requestsSince(testIdentity('reader'), plus(NOW, -DAY))).toBe(0);
  });

  it('keeps "already in the language" too, so the second ask is free', async () => {
    const { service, translator } = await translateEnv(db);
    translator.queue.push({ kind: 'already_in_target', sourceLanguage: 'Italian', usage: usage() });
    expect(await service.translate(menu('Ciao a tutti'))).toEqual({ kind: 'already', cached: false });
    expect(await service.translate(menu('Ciao a tutti', 'u2'))).toEqual({ kind: 'already', cached: true });
    expect(translator.requests).toHaveLength(1);
  });

  it('never keeps what /translate is given', async () => {
    const { service, translator } = await translateEnv(db);
    await service.translate(command('Dear R4s, we propose a NAP'));
    await service.translate(command('Dear R4s, we propose a NAP'));
    expect(translator.requests).toHaveLength(2);
    expect(await db.select().from(translations)).toEqual([]);
  });

  it('shows no translation for a refusal, a cut answer or a wrong one, and still counts their cost', async () => {
    const { service, translator, ledger } = await translateEnv(db);
    translator.queue.push(
      { kind: 'refused', category: 'general_harms', usage: usage(0.0001) },
      { kind: 'truncated', usage: usage(0.004) },
      { kind: 'invalid', detail: 'empty translation', usage: usage(0.0001) },
    );
    expect(await service.translate(menu('one'))).toEqual({ kind: 'refused' });
    expect(await service.translate(menu('two'))).toEqual({ kind: 'too_long' });
    expect(await service.translate(menu('three'))).toEqual({ kind: 'failed' });
    expect((await ledger.usage('2026-12-01', 'translate'))?.costUsd).toBe(0.0042);
    expect(await db.select().from(translations)).toEqual([]);
  });

  it('stops a user at the hourly limit; kept translations do not count', async () => {
    const { service, translator, clock } = await translateEnv(db, { limitPerHour: 2 });
    await service.translate(menu('uno', 'u1', 'm1'));
    await service.translate(menu('dos', 'u1', 'm2'));
    expect(await service.translate(menu('tres', 'u1', 'm3'))).toEqual({ kind: 'limited', perHour: 2 });
    expect(await service.translate(menu('uno', 'u1', 'm1'))).toMatchObject({
      kind: 'translated',
      cached: true,
    });
    expect(await service.translate(menu('tres', 'u2', 'm3'))).toMatchObject({ kind: 'translated' });
    clock.now = plus(NOW, 61 * MINUTE);
    expect(await service.translate(menu('cuatro', 'u1', 'm4'))).toMatchObject({ kind: 'translated' });
    expect(translator.requests).toHaveLength(4);
  });

  it('stops at the monthly budget with one alert at 80% and one at 100%', async () => {
    const { service, translator, posted, clock } = await translateEnv(db, { budgetUsd: 0.001 });
    for (let i = 0; i < 4; i++) translator.queue.push(translated(`t${i}`, 'Spanish', 0.0003));
    await service.translate(menu('uno', 'u1', 'm1'));
    await service.translate(menu('dos', 'u1', 'm2'));
    expect(posted).toEqual([]);
    // $0.0009 of $0.001: past 80%.
    await service.translate(menu('tres', 'u1', 'm3'));
    expect(posted).toEqual([s.budgetWarning('0.0009', '0.0010')]);
    // $0.0012: the budget is spent.
    await service.translate(menu('cuatro', 'u1', 'm4'));
    expect(posted).toEqual([s.budgetWarning('0.0009', '0.0010'), s.budgetReached('0.0010')]);
    expect(await service.translate(menu('cinco', 'u2', 'm5'))).toEqual({ kind: 'budget' });
    // A kept translation costs nothing and is still shown.
    expect(await service.translate(menu('uno', 'u2', 'm1'))).toMatchObject({
      kind: 'translated',
      cached: true,
    });
    expect(translator.requests).toHaveLength(4);
    expect(posted).toHaveLength(2);
    // On the 1st of next month (UTC) translation is back.
    clock.now = new Date('2027-01-01T00:00:00Z');
    expect(await service.translate(menu('cinco', 'u2', 'm5'))).toMatchObject({ kind: 'translated' });
  });

  it('warns at 80% of the budget without the error of floating point', async () => {
    const { service, addSpending, translator, posted } = await translateEnv(db, { budgetUsd: 3 });
    await addSpending('2026-12-01', 2.3);
    translator.queue.push(translated('uno', 'Spanish', 0.1));
    await service.translate(menu('uno'));
    // $2.40 of $3 is 80%, although 0.8 × 3 is 2.4000000000000004 in floating point.
    expect(posted).toEqual([s.budgetWarning('2.40', '3.00')]);
  });

  it('sends the alerts of the budget once a month: again in the next month', async () => {
    const { service, translator, posted, clock } = await translateEnv(db, { budgetUsd: 0.001 });
    for (let i = 0; i < 6; i++) translator.queue.push(translated(`t${i}`, 'Spanish', 0.0003));
    for (const [i, text] of ['uno', 'dos', 'tres'].entries())
      await service.translate(menu(text, 'u1', `m${i}`));
    expect(posted).toEqual([s.budgetWarning('0.0009', '0.0010')]);
    clock.now = new Date('2027-01-02T10:00:00Z');
    for (const [i, text] of ['cuatro', 'cinco', 'seis'].entries())
      await service.translate(menu(text, 'u1', `n${i}`));
    expect(posted).toEqual([s.budgetWarning('0.0009', '0.0010'), s.budgetWarning('0.0009', '0.0010')]);
  });

  it('tries the 80% alert again on the next use when #bot-log does not take it', async () => {
    const posted: string[] = [];
    let down = true;
    const audit = new AuditLog(
      db,
      async (text) => {
        if (down) throw new Error('Discord down');
        posted.push(text);
      },
      createLogger('silent'),
      null,
      new IdentityRepo(db),
    );
    const { service, translator } = await translateEnv(db, { budgetUsd: 0.002, audit });
    for (const cost of [0.0009, 0.0009, 0.0001, 0.0003])
      translator.queue.push(translated('t', 'Spanish', cost));
    // $0.0018 of $0.002: past 80%, but #bot-log is down.
    await service.translate(menu('uno', 'u1', 'm1'));
    await service.translate(menu('dos', 'u1', 'm2'));
    expect(posted).toEqual([]);
    down = false;
    // The next translation posts it.
    await service.translate(menu('tres', 'u1', 'm3'));
    expect(posted).toEqual([s.budgetWarning('0.0019', '0.0020')]);
  });

  it('tells #bot-log once a month that the budget is spent, and the answer never waits for it', async () => {
    let attempts = 0;
    let reached!: () => void;
    const atSink = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let giveUp!: () => void;
    const audit = new AuditLog(
      db,
      async () => {
        attempts++;
        if (attempts > 1) throw new Error('Discord down');
        reached();
        // #bot-log cannot be reached: the post fails only later (the sink of the app gives up after 10 s).
        await new Promise<void>((_, reject) => {
          giveUp = () => reject(new Error('bot-log timeout'));
        });
      },
      createLogger('silent'),
      null,
      new IdentityRepo(db),
    );
    const { service, addSpending, clock } = await translateEnv(db, { budgetUsd: 20, audit });
    await addSpending('2026-12-01', 20);
    let answered = false;
    const asked = service.translate(menu('uno')).then((outcome) => {
      answered = true;
      return outcome;
    });
    await atSink;
    // The post to #bot-log is still pending (giveUp is not called yet): the answer is out all the same, once the row
    // of the request is saved.
    await vi.waitFor(() => expect(answered).toBe(true));
    expect(await asked).toEqual({ kind: 'budget' });
    giveUp();
    // #bot-log did not take it: the next refused asks do not try again.
    expect(await service.translate(menu('dos', 'u2', 'm2'))).toEqual({ kind: 'budget' });
    expect(await service.translate(menu('tres', 'u3', 'm3'))).toEqual({ kind: 'budget' });
    expect(attempts).toBe(1);
    // Next month, spent again: one more alert.
    clock.now = new Date('2027-01-02T10:00:00Z');
    await addSpending('2027-01-01', 20);
    expect(await service.translate(menu('cuatro', 'u2', 'm4'))).toEqual({ kind: 'budget' });
    expect(await service.translate(menu('cinco', 'u3', 'm5'))).toEqual({ kind: 'budget' });
    expect(attempts).toBe(2);
  });

  it('tells #bot-log once when the budget was spent by calls already counted', async () => {
    const { service, addSpending, posted, translator } = await translateEnv(db, { budgetUsd: 20 });
    await addSpending('2026-12-01', 20);
    expect(await service.translate(menu('uno'))).toEqual({ kind: 'budget' });
    expect(await service.translate(menu('dos', 'u2', 'm2'))).toEqual({ kind: 'budget' });
    expect(posted).toEqual([s.budgetReached('20.00')]);
    expect(translator.requests).toEqual([]);
  });

  it('says the service is unavailable, and tells #bot-log of a wrong key at most once an hour', async () => {
    const { service, translator, posted, clock } = await translateEnv(db);
    const wrongKey = { kind: 'misconfigured', reason: 'AuthenticationError (HTTP 401)' } as const;
    translator.queue.push(wrongKey, wrongKey, wrongKey);
    expect(await service.translate(menu('uno'))).toEqual({ kind: 'unavailable' });
    expect(await service.translate(menu('dos', 'reader', 'm2'))).toEqual({ kind: 'unavailable' });
    expect(posted).toEqual([s.misconfigured('AuthenticationError (HTTP 401)')]);
    clock.now = plus(NOW, 60 * MINUTE);
    await service.translate(menu('tres', 'reader', 'm3'));
    expect(posted).toHaveLength(2);
  });

  it('tells #bot-log once when the service has been down for more than 15 minutes', async () => {
    const { service, translator, posted, clock } = await translateEnv(db);
    const down = { kind: 'unavailable', reason: 'server error (529)' } as const;
    translator.queue.push(down, down, down, translated('ok'), down, down);
    await service.translate(menu('a', 'u1', 'm1'));
    clock.now = plus(NOW, 15 * MINUTE);
    await service.translate(menu('b', 'u1', 'm2'));
    expect(posted).toEqual([]);
    clock.now = plus(NOW, 16 * MINUTE);
    await service.translate(menu('c', 'u1', 'm3'));
    expect(posted).toEqual([s.outage]);
    // It answered: a new outage starts from zero.
    await service.translate(menu('d', 'u1', 'm4'));
    await service.translate(menu('e', 'u1', 'm5'));
    clock.now = plus(NOW, 30 * MINUTE);
    await service.translate(menu('f', 'u1', 'm6'));
    expect(posted).toEqual([s.outage]);
  });

  it('logs ids, language, outcome and tokens of a translation, never the text', async () => {
    const lines: string[] = [];
    const logger = createLogger('info', { write: (line: string) => lines.push(line) });
    const { service } = await translateEnv(db, { logger });
    await service.translate(menu('Mensaje secreto del R5'));
    const line = JSON.parse(lines.find((l) => l.includes('"msg":"translation"')) ?? '{}');
    expect(line).toMatchObject({
      mode: 'menu',
      identityId: testIdentity('reader'),
      messageId: 'm1',
      targetLanguage: 'Italian',
      outcome: 'translated',
      cached: false,
      inputTokens: 900,
      outputTokens: 100,
    });
    expect(lines.join('')).not.toContain('secreto');
  });

  it('gives the translation of a paid call even when its cost or the translation cannot be saved', async () => {
    const lines: string[] = [];
    const logger = createLogger('warn', { write: (line: string) => lines.push(line) });
    const { service } = await translateEnv(db, {
      repo: new NoSavesRepo(db),
      ledger: new NoSavesLedger(db),
      logger,
    });
    expect(await service.translate(menu('Hola'))).toEqual({
      kind: 'translated',
      text: '[Italian] Hola',
      sourceLanguage: 'Spanish',
      cached: false,
    });
    const warnings = lines.map((l) => JSON.parse(l)).filter((l) => l.level === 40);
    expect(warnings.map((w) => [w.msg, w.step, w.inputTokens, w.outputTokens, w.costUsd])).toEqual([
      ['could not save after a paid model call', 'cost', 900, 100, 0.0002],
      ['could not save after a paid model call', 'cache', 900, 100, 0.0002],
    ]);
  });

  it('does not call a call paid in the log when the model never answered', async () => {
    const lines: string[] = [];
    const logger = createLogger('warn', { write: (line: string) => lines.push(line) });
    const { service, translator } = await translateEnv(db, { ledger: new NoSavesLedger(db), logger });
    translator.queue.push({ kind: 'unavailable', reason: 'timeout' });
    expect(await service.translate(menu('Hola'))).toEqual({ kind: 'unavailable' });
    const warnings = lines.map((l) => JSON.parse(l)).filter((l) => l.level === 40);
    expect(warnings.map((w) => [w.msg, w.step, w.result, w.costUsd])).toEqual([
      ['could not save after a model call', 'cost', 'unavailable', undefined],
    ]);
  });

  it('erases what a user wrote and asked, and purges what is older than 30 days', async () => {
    const { service, repo } = await translateEnv(db);
    await service.translate(menu('Hola'));
    await service.eraseUser(testIdentity('author'));
    expect(await db.select().from(translations)).toEqual([]);
    expect(await repo.requestsSince(testIdentity('reader'), plus(NOW, -DAY))).toBe(1);
    await service.eraseUser(testIdentity('reader'));
    expect(await repo.requestsSince(testIdentity('reader'), plus(NOW, -DAY))).toBe(0);
    await service.translate(menu('Hola'));
    await service.purge(plus(NOW, 29 * DAY));
    expect(await db.select().from(translations)).toHaveLength(1);
    await service.purge(plus(NOW, 31 * DAY));
    expect(await db.select().from(translations)).toEqual([]);
  });

  it('counts only the spending of the translations against their budget', async () => {
    const { service, translator } = await translateEnv(db, { budgetUsd: 1 });
    await db.insert(aiUsage).values({ month: '2026-12-01', feature: 'writing', costUsd: 5 });
    expect(await service.translate(menu('Hola'))).toMatchObject({ kind: 'translated' });
    expect(translator.requests).toHaveLength(1);
  });

  it('calls the model with the model and the effort of the settings, read at every request', async () => {
    const { service, translator, settings } = await translateEnv(db);
    await service.translate(menu('uno', 'u1', 'm1'));
    settings.model = 'claude-sonnet-5-5';
    settings.effort = 'medium';
    await service.translate(menu('dos', 'u1', 'm2'));
    expect(translator.calls).toEqual([
      { model: 'claude-haiku-5-5', effort: 'low' },
      { model: 'claude-sonnet-5-5', effort: 'medium' },
    ]);
  });

  it('stops at the hourly limit and the budget of the settings of the moment', async () => {
    const { service, settings } = await translateEnv(db, { limitPerHour: 1 });
    await service.translate(menu('uno', 'u1', 'm1'));
    expect(await service.translate(menu('dos', 'u1', 'm2'))).toEqual({ kind: 'limited', perHour: 1 });
    settings.userLimitPerHour = 5;
    expect(await service.translate(menu('dos', 'u1', 'm2'))).toMatchObject({ kind: 'translated' });
    // Two translations of $0.0002 are spent: a budget of $0.0004 is reached.
    settings.monthlyBudgetUsd = 0.0004;
    expect(await service.translate(menu('tres', 'u1', 'm3'))).toEqual({ kind: 'budget' });
  });

  it('writes one row of ai_calls for every outcome, and the spending of the answers', async () => {
    const { service, translator, settings, ledger } = await translateEnv(db, { limitPerHour: 6 });
    translator.queue.push(
      translated('uno'),
      { kind: 'refused', category: 'cyber', usage: usage(0.0001) },
      { kind: 'truncated', usage: usage(0.004) },
      { kind: 'invalid', detail: 'empty translation', usage: usage(0.0001) },
      { kind: 'unavailable', reason: 'timeout' },
      {
        kind: 'translated',
        text: 'cinco',
        sourceLanguage: 'Spanish',
        usage: { ...usage(0.0023, 'claude-sonnet-5'), fallback: true },
      },
    );
    for (const [i, text] of ['uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis'].entries()) {
      await service.translate(menu(text, 'u1', `m${i + 1}`));
    }
    // From the cache of the translations, for another person.
    await service.translate(menu('uno', 'u2', 'm1'));
    // The seventh request of u1 in the hour.
    expect(await service.translate(menu('siete', 'u1', 'm7'))).toEqual({ kind: 'limited', perHour: 6 });
    settings.monthlyBudgetUsd = 0.001;
    expect(await service.translate(menu('ocho', 'u2', 'm8'))).toEqual({ kind: 'budget' });
    const rows = await db.select().from(aiCalls).orderBy(aiCalls.id);
    const asked = (source: string | null, cached = false) => ({
      mode: 'menu',
      source,
      target: 'Italian',
      cached,
    });
    expect(
      rows.map((r) => [r.outcome, r.identityId, r.servedModel, r.costUsd, r.durationMs, r.details]),
    ).toEqual([
      ['ok', U1, null, 0.0002, 0, asked('Spanish')],
      ['refused', U1, null, 0.0001, 0, asked(null)],
      ['truncated', U1, null, 0.004, 0, asked(null)],
      ['invalid', U1, null, 0.0001, 0, asked(null)],
      ['error', U1, null, 0, 0, asked(null)],
      ['fallback', U1, 'claude-sonnet-5', 0.0023, 0, asked('Spanish')],
      ['ok', U2, null, 0, null, asked('Spanish', true)],
      ['rate_limited', U1, null, 0, null, asked(null)],
      ['budget', U2, null, 0, null, asked(null)],
    ]);
    expect(
      rows.every((r) => r.model === 'claude-haiku-5-5' && r.effort === 'low' && r.feature === 'translate'),
    ).toBe(true);
    expect((await ledger.usage('2026-12-01', 'translate'))?.costUsd).toBeCloseTo(0.0067, 10);
  });

  it('measures the time of a call', async () => {
    const times = [1000, 1450];
    const { service } = await translateEnv(db, { stopwatch: () => times.shift() ?? 0 });
    await service.translate(menu('Hola'));
    expect((await db.select().from(aiCalls))[0]?.durationMs).toBe(450);
  });

  it('answers when the row of a request that never reached the model cannot be saved', async () => {
    const lines: string[] = [];
    const logger = createLogger('warn', { write: (line: string) => lines.push(line) });
    const { service, addSpending } = await translateEnv(db, {
      budgetUsd: 1,
      ledger: new NoSavesLedger(db),
      logger,
    });
    await addSpending('2026-12-01', 1);
    expect(await service.translate(menu('Hola'))).toEqual({ kind: 'budget' });
    const warnings = lines.map((l) => JSON.parse(l)).filter((l) => l.level === 40);
    expect(warnings.map((w) => [w.msg, w.outcome])).toEqual([['could not save the AI call', 'budget']]);
  });
});
