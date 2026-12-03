// src/modules/donations/strings.ts
export interface BotLogLine {
  type: string;
  amount: string;
  currency: string;
  /** Display name for a public donation, null for a private one. */
  from: string | null;
  /** e.g. "month at 60% of 20.00 EUR"; null without a goal in this currency. */
  month: string | null;
  announced: boolean;
}

export const donationsStrings = {
  anonymous: 'An anonymous chief',
  titleCoffees: (name: string, coffees: number) =>
    `☕ ${name} bought ${coffees} ${coffees === 1 ? 'coffee' : 'coffees'}!`,
  titleSupported: (name: string) => `☕ ${name} supported the server!`,
  titleSubscription: (name: string, tier: string | null) =>
    `⭐ ${name} became a monthly supporter!${tier === null ? '' : ` (${tier})`}`,
  footer: 'Ko-fi · thank you for keeping the furnace burning',
  testFooter: 'Ko-fi test · not counted and not posted in #supporters',
  supportButton: 'Support the server',
  /** The field of the embed with the monthly goal, the same numbers as the bar of the GIF. */
  goalField: 'Monthly goal',
  goalValue: (from: number, to: number, reached: boolean) =>
    `${from}% → ${to}%${reached ? ' · goal reached!' : ''}`,
  /** The alt text of the GIF: what it shows, in a few words. */
  gifAlt: (g: {
    subscription: boolean;
    mugs: number;
    goal: { from: number; to: number; reached: boolean } | null;
  }) =>
    [
      g.subscription
        ? 'New monthly supporter: a coffee mug and a star.'
        : `Thank you! ${g.mugs === 1 ? 'A coffee mug' : `${g.mugs} coffee mugs`}.`,
      g.goal === null
        ? null
        : `Monthly goal bar from ${g.goal.from}% to ${g.goal.to}%${g.goal.reached ? ': goal reached!' : '.'}`,
    ]
      .filter((part) => part !== null)
      .join(' '),
  wrongToken: '⚠️ A Ko-fi webhook arrived with a wrong verification token: check KOFI_VERIFICATION_TOKEN.',
  unreadable: (fields: string[]) =>
    `⚠️ A Ko-fi payment arrived but could not be read (fields: ${fields.join(', ')}). It was not saved: check it on Ko-fi.`,
  supportersMissing:
    '⚠️ Donation received, but #supporters is missing: run /setup apply. It will not be posted.',
  supportersMissingAtStartup: '⚠️ The donations module is on, but #supporters is missing: run /setup apply.',
  monthLine: (percent: number, goal: string, currency: string) =>
    `month at ${percent}% of ${goal} ${currency}`,
  botLogLine: (l: BotLogLine) =>
    `☕ Ko-fi ${l.type}: ${l.amount} ${l.currency}, ${l.from === null ? 'private' : `public, from ${l.from}`} · ` +
    `${l.month ?? 'no monthly goal'} · ${l.announced ? 'posted in #supporters' : 'not announced'}`,
};
