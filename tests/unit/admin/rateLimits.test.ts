import { describe, expect, it } from 'vitest';
import { CHANGES_PER_MINUTE } from '../../../src/core/web/security.ts';
import { isSingleMark, MARKS_PER_MINUTE } from '../../../src/modules/admin/app.ts';

describe('the buckets of the changes', () => {
  it('counts only a single mark of attendance in the marks bucket', () => {
    expect(isSingleMark('PUT', '/api/admin/occurrences/12/attendance/300000000000000001')).toBe(true);
    expect(isSingleMark('POST', '/api/admin/occurrences/12/attendance/from-answers')).toBe(false);
    expect(isSingleMark('PUT', '/api/admin/members/3/diplomat')).toBe(false);
    expect(isSingleMark('PUT', '/api/admin/occurrences/12/attendance/3/extra')).toBe(false);
    expect([CHANGES_PER_MINUTE, MARKS_PER_MINUTE]).toEqual([60, 300]);
  });
});
