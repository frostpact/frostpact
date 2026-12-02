/**
 * Every request to an outside service says who sends it: the project, its version, its address and
 * what the request is for. No browser headers.
 */
export function userAgent(gitSha: string, purpose: string): string {
  return `Frostpact/${gitSha.slice(0, 7)} (+https://github.com/frostpact/frostpact; ${purpose})`;
}
