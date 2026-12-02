import { describe, expect, it } from 'vitest';
import { playerSummary } from '../../../src/modules/members/handlers/registration.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';

const GIFTCODES =
  "🎁 The bot redeems gift codes for your accounts automatically. If you'd rather redeem them yourself, press **Turn off** in #gift-codes.";

describe('/member add texts', () => {
  it('writes the DM of a registration by the staff, with the gift code line of the approval DM', () => {
    expect(s.dmAdded('ELM', 'R2', 'FrostyChief', '123456789', false)).toBe(
      [
        '✅ The staff of **ELM** registered you as a member (rank R2) with the player account **FrostyChief** (123456789). Welcome!',
        "If this account isn't yours, open a ticket or use /unregister.",
      ].join('\n\n'),
    );
    expect(s.dmAdded('ELM', 'R2', 'FrostyChief', '123456789', true).split('\n\n')).toEqual([
      '✅ The staff of **ELM** registered you as a member (rank R2) with the player account **FrostyChief** (123456789). Welcome!',
      GIFTCODES,
      "If this account isn't yours, open a ticket or use /unregister.",
    ]);
    expect(s.dmApproved('ELM', 'R2', true).split('\n\n')).toEqual([
      '✅ Your registration to **ELM** was approved (rank R2). Welcome!',
      GIFTCODES,
    ]);
  });

  it('writes the previews with the player line of "Is this you?"', () => {
    const player = {
      fid: '123456789',
      nickname: 'Frosty_Chief',
      furnaceLevel: 80,
      kid: 5678,
      allianceTag: 'ELM',
      allianceRank: 'R3',
    };
    expect(playerSummary(player)).toBe('Frosty\\_Chief · FC10 · State 5678 · In game: ELM (R3)');
    expect(s.addPrompt('<@u1>', 'ELM', 'R2', playerSummary(player))).toBe(
      'Register <@u1> in **ELM** as R2?\nFrosty\\_Chief · FC10 · State 5678 · In game: ELM (R3)',
    );
    expect(s.addManualSummary('FrostyChief', 'FC5')).toBe('**FrostyChief** · FC5 · ⚠️ entered by hand');
    expect(s.addManualSummary('FrostyChief', null)).toBe('**FrostyChief** · ⚠️ entered by hand');
  });

  it('has the exact outcome and error texts', () => {
    expect(s.addNotFound('123456789')).toBe(
      'Player 123456789 was not found on Whiteout Stats: enter the details by hand.',
    );
    expect(s.addUnavailable).toBe('Whiteout Stats is not answering: enter the details by hand.');
    expect(s.addDone('<@u1>', 'ELM', 'R2')).toBe('✅ <@u1> registered in **ELM** as R2.');
    expect(s.addCancelled).toBe('Cancelled: nothing changed.');
    expect(s.addExpired).toBe('This preview has expired: run /member add again.');
    expect(s.addAlreadyMember('<@u1>')).toBe('<@u1> is already a member.');
    expect(s.addAlreadyPending('<@u1>', 'ELM')).toBe(
      '<@u1> already has a pending request: approve it from its card in #elm-staff.',
    );
    expect(s.addFidTaken('123456789')).toBe('Player ID 123456789 is already registered to another member.');
    expect(s.addBot).toBe("Bots can't be registered.");
    expect(s.addPickAlliance).toBe('You are not in an alliance: choose one with the alliance option.');
  });
});
