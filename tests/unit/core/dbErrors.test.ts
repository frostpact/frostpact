import { describe, expect, it } from 'vitest';
import { isUniqueViolation } from '../../../src/core/db/errors.ts';

describe('isUniqueViolation', () => {
  it('finds the Postgres code on the error or on its causes', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
    expect(isUniqueViolation(new Error('wrapped', { cause: { code: '23505' } }))).toBe(true);
  });

  it('ignores other errors and values', () => {
    expect(isUniqueViolation({ code: '23503' })).toBe(false);
    expect(isUniqueViolation(new Error('x'))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation('23505')).toBe(false);
  });

  it('checks the name of the constraint when one is given', () => {
    // As node-postgres reports it, under the DrizzleQueryError of the failed query.
    const wrapped = new Error('Failed query', {
      cause: { code: '23505', constraint: 'tickets_one_open_per_type' },
    });
    expect(isUniqueViolation(wrapped, 'tickets_one_open_per_type')).toBe(true);
    expect(isUniqueViolation(wrapped, 'tickets_channel')).toBe(false);
    expect(isUniqueViolation({ code: '23505' }, 'tickets_channel')).toBe(false);
    expect(isUniqueViolation(wrapped)).toBe(true);
  });
});
