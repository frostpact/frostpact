import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../src/core/web/errors.ts';
import {
  aiCallsCsv,
  bucketStarts,
  usageFilter,
  type AiCallRow,
} from '../../../src/modules/admin/read/aiUsage.ts';

const NOW = new Date('2026-11-24T15:00:00Z');
const fields = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof ApiError) return err.fields;
  }
  return null;
};

describe('the period of AI usage', () => {
  it('is the last 30 days (UTC) by default, a bar a day', () => {
    const f = usageFilter({}, NOW);
    expect([f.fromDay, f.toDay, f.from.toISOString(), f.to.toISOString(), f.bucket, f.feature]).toEqual([
      '2026-10-26',
      '2026-11-24',
      '2026-10-26T00:00:00.000Z',
      '2026-11-25T00:00:00.000Z',
      'day',
      null,
    ]);
    expect(bucketStarts(f)).toHaveLength(30);
  });

  it('draws a bar a week, from Monday, past 92 days', () => {
    expect(usageFilter({ from: '2026-08-25', to: '2026-11-24' }, NOW).bucket).toBe('day');
    const year = usageFilter({ from: '2025-12-01', to: '2026-11-30', feature: 'translate' }, NOW);
    expect(year.bucket).toBe('week');
    const starts = bucketStarts(year);
    expect(starts).toHaveLength(53);
    expect([starts[0], starts.at(-1)]).toEqual(['2025-12-01', '2026-11-30']);
    // A period that starts on a Thursday begins with the Monday before.
    expect(bucketStarts(usageFilter({ from: '2025-11-27', to: '2026-11-24' }, NOW))[0]).toBe('2025-11-24');
  });

  it('refuses a period upside down or longer than 366 days', () => {
    expect(fields(() => usageFilter({ from: '2026-11-25', to: '2026-11-24' }, NOW))).toEqual({
      from: 'The first day must not be after the last.',
    });
    expect(fields(() => usageFilter({ from: '2025-11-23', to: '2026-11-24' }, NOW))).toEqual({
      from: 'Choose at most 366 days.',
    });
  });
});

describe('the CSV of the AI calls', () => {
  it('writes one line per call with the id of the person only, six decimals of dollars and the details as JSON', () => {
    const row: AiCallRow = {
      id: 7,
      at: new Date('2026-11-20T10:00:05Z'),
      feature: 'translate',
      model: 'claude-sonnet-5-5',
      servedModel: 'claude-sonnet-5',
      effort: 'low',
      identityId: null,
      outcome: 'fallback',
      inputTokens: 900,
      outputTokens: 50,
      cacheReadTokens: 300,
      cacheWriteTokens: 0,
      costUsd: 0.0023,
      durationMs: 2000,
      details: { mode: 'menu', source: 'Spanish', target: 'Italian', cached: false },
    };
    expect(aiCallsCsv([row]).split('\r\n')).toEqual([
      'id,at_utc,feature,model,served_model,effort,identity_id,outcome,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd,duration_ms,details',
      '7,2026-11-20T10:00:05.000Z,translate,claude-sonnet-5-5,claude-sonnet-5,low,,fallback,900,50,300,0,0.002300,2000,"{""mode"":""menu"",""source"":""Spanish"",""target"":""Italian"",""cached"":false}"',
      '',
    ]);
  });
});
