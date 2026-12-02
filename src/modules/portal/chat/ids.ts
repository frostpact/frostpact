/** The id of a row from the API, or null when it cannot be one (more than a number holds). */
export function rowIdOf(text: string): number | null {
  const n = Number(text);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
