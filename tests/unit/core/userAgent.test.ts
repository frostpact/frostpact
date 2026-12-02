import { describe, expect, it } from 'vitest';
import { userAgent } from '../../../src/core/userAgent.ts';

describe('the User-Agent of the requests', () => {
  it('says the project, its version and what it does, with the address of the project', () => {
    expect(userAgent('0104cc8f9a', 'alliance gift code redeemer; one request at a time')).toBe(
      'Frostpact/0104cc8 (+https://github.com/frostpact/frostpact; alliance gift code redeemer; one request at a time)',
    );
    expect(userAgent('dev', 'x')).toBe('Frostpact/dev (+https://github.com/frostpact/frostpact; x)');
  });
});
