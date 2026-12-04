/**
 * Lower case without accents: "Ñoño" and "nono" match. The mentions route, the people search and the search of the
 * forums of the portal compare texts folded with it; the bridge folds the search text of the posts with it.
 */
export const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
