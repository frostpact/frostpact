/** Everything the writing module says on Discord. */
export const writingStrings = {
  budgetWarning: (spent: string, budget: string) =>
    `⚠️ The writing help has used 80% of this month's budget: $${spent} of $${budget}.`,
  budgetReached: (budget: string) =>
    `⛔ The monthly budget of the writing help ($${budget}) is spent: it is off until the 1st of next month (UTC).`,
  misconfigured: (reason: string) =>
    `⚠️ The writing help is failing: the Anthropic API rejected the request (${reason}). Check ANTHROPIC_API_KEY and the workspace in the Anthropic Console.`,
  outage: '⚠️ The writing help has been unavailable for more than 15 minutes.',
} as const;
