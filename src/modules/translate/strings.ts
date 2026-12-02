/** Everything the translate module shows on Discord. */
export const translateStrings = {
  menuCommand: 'Translate to my language',
  nothing: 'Nothing to translate.',
  already: (language: string) => `Already in ${language}.`,
  refused: "Couldn't translate this message.",
  tooLong: 'This message is too long to translate.',
  unavailable: 'Translation service unavailable, try again later.',
  budget: 'Monthly translation budget reached. Translations are back on the 1st of the month.',
  limited: (perHour: number) => `You can translate up to ${perHour} messages an hour. Try again later.`,
  footer: (source: string, target: string) => `${source} → ${target}`,
  publicFooter: (source: string, target: string, minutes: number) =>
    `${source} → ${target} · deleted in ${minutes} min`,
  budgetWarning: (spent: string, budget: string) =>
    `⚠️ Translations have used 80% of this month's budget: $${spent} of $${budget}.`,
  budgetReached: (budget: string) =>
    `⛔ The monthly translation budget ($${budget}) is spent: translations are off until the 1st of next month (UTC).`,
  misconfigured: (reason: string) =>
    `⚠️ Translations are failing: the Anthropic API rejected the request (${reason}). Check ANTHROPIC_API_KEY and the workspace in the Anthropic Console.`,
  outage: '⚠️ The translation service has been unavailable for more than 15 minutes.',
} as const;
