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
