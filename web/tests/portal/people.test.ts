import { describe, expect, it } from 'vitest';
import { canSearchPeople } from '@portal/lib/people';

describe('canSearchPeople', () => {
  it('follows the rule of the server', () => {
    expect(canSearchPeople('da')).toBe(true);
    expect(canSearchPeople(' a ')).toBe(false);
    expect(canSearchPeople('é́')).toBe(false);
    expect(canSearchPeople('́́')).toBe(false);
    expect(canSearchPeople('a'.repeat(32))).toBe(true);
    expect(canSearchPeople('a'.repeat(33))).toBe(false);
    expect(canSearchPeople(` ${'a'.repeat(32)} `)).toBe(true);
  });
});
