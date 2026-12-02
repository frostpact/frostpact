import { readFileSync } from 'node:fs';
import type { ModalBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { GIFT_CODE_MAX_LENGTH, GIFT_CODE_MIN_LENGTH } from '../../../src/adapters/giftCodes.ts';
import { giftcodeCommands } from '../../../src/modules/giftcodes/handlers/giftcodes.ts';
import {
  MAX_ATTEMPTS,
  POLL_EVERY_MIN,
  PROFILE_CODES,
  SOURCE_DOWN_AFTER,
  SOURCE_DOWN_MIN,
  UNKNOWN_LIMIT,
} from '../../../src/modules/giftcodes/limits.ts';
import { giftcodesStrings as s } from '../../../src/modules/giftcodes/strings.ts';
import { addCodeModal } from '../../../src/modules/giftcodes/ui.ts';

describe('gift code limits', () => {
  it('live in a file with no imports, so the texts and the rules can both read them', () => {
    expect(readFileSync('src/modules/giftcodes/limits.ts', 'utf8')).not.toMatch(/^\s*import\b/m);
    expect(SOURCE_DOWN_MIN).toBe((SOURCE_DOWN_AFTER - 1) * POLL_EVERY_MIN);
  });

  it('give the numbers of the texts, which read as before', () => {
    expect(s.panelBody).toContain(`\`/profile\` shows your last ${PROFILE_CODES} codes.`);
    expect(s.profileTitle).toBe(`Gift codes (last ${PROFILE_CODES})`);
    expect(s.invalidCode).toBe(
      `A gift code is ${GIFT_CODE_MIN_LENGTH}–${GIFT_CODE_MAX_LENGTH} letters and digits, e.g. VAX5g254j.`,
    );
    expect(s.pauseUnknown('x')).toBe(`${UNKNOWN_LIMIT} unknown answers in a row (last: x)`);
    expect(s.pauseCanaryFailed('C', 'e')).toBe(`could not check code C after ${MAX_ATTEMPTS} attempts (e)`);
    expect(s.sourceDown('r')).toContain(`has not answered for ${SOURCE_DOWN_MIN} minutes (r)`);
    // With today's values the texts are the same as before the constants.
    expect(s.profileTitle).toBe('Gift codes (last 5)');
    expect(s.invalidCode).toBe('A gift code is 3–32 letters and digits, e.g. VAX5g254j.');
    expect(s.pauseUnavailable('HTTP 503')).toBe(
      'the gift code service was unavailable at the 3rd attempt for an account (HTTP 503); resume with /giftcode resume when it is back',
    );
    expect(s.sourceDown('HTTP 503')).toBe(
      '⚠️ The gift code list of whiteoutsurvival.dev has not answered for 20 minutes (HTTP 503). R4s can still add codes with /giftcode add.',
    );
  });

  it('give the length of a code to /giftcode add and to the form', () => {
    const add = giftcodeCommands[0]?.options?.[0] as {
      options?: { min_length?: number; max_length?: number }[];
    };
    expect(add.options?.[0]).toMatchObject({
      min_length: GIFT_CODE_MIN_LENGTH,
      max_length: GIFT_CODE_MAX_LENGTH,
    });
    expect(JSON.stringify((addCodeModal() as ModalBuilder).toJSON())).toContain(
      `"min_length":${GIFT_CODE_MIN_LENGTH},"max_length":${GIFT_CODE_MAX_LENGTH}`,
    );
  });
});
