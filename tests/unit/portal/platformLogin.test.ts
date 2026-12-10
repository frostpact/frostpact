import { describe, expect, it } from 'vitest';
import { UsedTokens } from '../../../src/modules/portal/auth/platformLogin.ts';

describe('UsedTokens', () => {
  it('accepts a jti once', () => {
    const used = new UsedTokens();
    expect(used.use('a'.repeat(20), 1060, 1000)).toBe(true);
    expect(used.use('a'.repeat(20), 1060, 1001)).toBe(false);
    expect(used.use('b'.repeat(20), 1060, 1001)).toBe(true);
  });

  it('forgets a jti after its exp and empties the map', () => {
    const used = new UsedTokens();
    for (let i = 0; i < 1000; i++) used.use(`jti-${i}`.padEnd(20, 'x'), 1060, 1000);
    expect(used.size).toBe(1000);
    expect(used.use('fresh'.padEnd(20, 'x'), 1200, 1061)).toBe(true);
    expect(used.size).toBe(1);
  });
});
