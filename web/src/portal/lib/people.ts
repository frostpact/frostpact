/** As the server folds a search text (src/modules/portal/chat/fold.ts): accents off, lower case. */
export const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The rule of `peopleQuery`: 2 to 32 characters after trim, and 2 or more left after fold (else the server says 400). */
export function canSearchPeople(q: string): boolean {
  const text = q.trim();
  return text.length <= 32 && fold(text).length >= 2;
}
