/** Lower case without accents: "Ñoño" and "nono" match (the mentions route and the people search). */
export const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
