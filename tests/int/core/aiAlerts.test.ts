import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiAlerts, type AiAlertTexts } from '../../../src/core/ai/alerts.ts';
import { AiLedger, type AiCallRecord } from '../../../src/core/ai/ledger.ts';
import { usage } from '../../fakes/fakeTranslator.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const AT = new Date('2026-12-04T10:00:00Z');
const texts: AiAlertTexts = {
  budgetWarning: (spent, budget) => `warn ${spent}/${budget}`,
  budgetReached: (budget) => `spent ${budget}`,
  misconfigured: (reason) => `config ${reason}`,
  outage: 'outage',
};
const call = (cost: number, at = AT): AiCallRecord => ({
  at,
  feature: 'writing',
  model: 'claude-sonnet-5-5',
  effort: 'high',
  identityId: testIdentity('u1'),
  outcome: 'ok',
  usage: usage(cost),
  durationMs: 1000,
  details: {},
});

function alerts(notify = vi.fn(async (_text: string) => true)) {
  const ledger = new AiLedger(db);
  return { ledger, notify, alerts: new AiAlerts({ feature: 'writing', ledger, audit: { notify }, texts }) };
}

describe('AiAlerts', () => {
  it('warns at 80% of the budget once a month, and says once when it is spent', async () => {
    const { ledger, notify, alerts: a } = alerts();
    for (const cost of [0.5, 0.35, 0.1, 0.1]) {
      const { month } = await ledger.record(call(cost));
      await a.spent(month, 1, AT);
    }
    // usd(): four decimals below a dollar, cents from a dollar up.
    expect(notify.mock.calls.map(([text]) => text)).toEqual(['warn 0.8500/1.00', 'spent 1.00']);
    expect(await a.withinBudget(1, AT)).toBe(false);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('counts only its own feature in the budget', async () => {
    const { ledger, alerts: a } = alerts();
    await ledger.record({ ...call(5), feature: 'translate' });
    expect(await a.withinBudget(1, AT)).toBe(true);
  });

  it('tries the warning again when #bot-log did not take it', async () => {
    const notify = vi.fn(async (_text: string) => false);
    const { ledger, alerts: a } = alerts(notify);
    const { month } = await ledger.record(call(0.9));
    await a.spent(month, 1, AT);
    notify.mockResolvedValue(true);
    await a.spent(month, 1, AT);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('reports a rejected configuration at most once an hour', async () => {
    const { notify, alerts: a } = alerts();
    await a.watch({ kind: 'misconfigured', reason: 'AuthenticationError (HTTP 401)' }, AT);
    await a.watch(
      { kind: 'misconfigured', reason: 'AuthenticationError (HTTP 401)' },
      new Date(AT.getTime() + 59 * 60_000),
    );
    await a.watch(
      { kind: 'misconfigured', reason: 'AuthenticationError (HTTP 401)' },
      new Date(AT.getTime() + 60 * 60_000),
    );
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledWith('config AuthenticationError (HTTP 401)');
  });

  it('reports an outage longer than 15 minutes once, and forgets it after an answer', async () => {
    const { notify, alerts: a } = alerts();
    const at = (min: number) => new Date(AT.getTime() + min * 60_000);
    await a.watch({ kind: 'unavailable' }, at(0));
    await a.watch({ kind: 'unavailable' }, at(15));
    expect(notify).not.toHaveBeenCalled();
    await a.watch({ kind: 'unavailable' }, at(16));
    await a.watch({ kind: 'unavailable' }, at(30));
    expect(notify).toHaveBeenCalledTimes(1);
    await a.watch({ kind: 'answered' }, at(31));
    await a.watch({ kind: 'unavailable' }, at(32));
    await a.watch({ kind: 'unavailable' }, at(48));
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
