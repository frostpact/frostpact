/** The address of a calendar for the apps that subscribe to webcal:// (the phone opens its calendar with it). */
export const webcalUrl = (url: string): string => url.replace(/^https:/, 'webcal:');

/** The attendance history, newest first; `null` keeps all of it. */
export function historyRows<T extends { startsAt: string }>(dots: readonly T[], max: number | null): T[] {
  const sorted = [...dots].sort((a, b) => new Date(b.startsAt).getTime() - new Date(a.startsAt).getTime());
  return max === null ? sorted : sorted.slice(0, max);
}
