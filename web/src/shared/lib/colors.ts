/** Gradient of the phases (red -> yellow -> green), with soft tones. */
const STOPS: [number, number, number][] = [
  [240, 86, 90],
  [246, 197, 68],
  [47, 179, 111],
];
function mix(a: [number, number, number], b: [number, number, number], t: number) {
  return a.map((v, i) => Math.round(v + (b[i] - v) * t)) as [number, number, number];
}
/** The colour of phase i of n phases (i = 0 .. n-1). */
export function phaseColor(i: number, n: number): string {
  if (n <= 1) return rgb(STOPS[2]);
  const t = i / (n - 1);
  const c = t < 0.5 ? mix(STOPS[0], STOPS[1], t * 2) : mix(STOPS[1], STOPS[2], (t - 0.5) * 2);
  return rgb(c);
}
export const phaseColors = (n: number) => Array.from({ length: n }, (_, i) => phaseColor(i, n));
const rgb = (c: [number, number, number]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
/**
 * Colours for avatars and categories, picked deterministically (e.g. idx = sum of the char codes % length). Each one
 * keeps 4.5:1 with the white initials on it (the 600 or 700 shade of its hue).
 */
export const AVATAR_COLORS = [
  '#062B4C',
  '#047857',
  '#4F46E5',
  '#B45309',
  '#DB2777',
  '#0369A1',
  '#7C3AED',
  '#DC2626',
  '#0F766E',
];
export const avatarColor = (key: string) =>
  AVATAR_COLORS[[...key].reduce((s, ch) => s + ch.charCodeAt(0), 0) % AVATAR_COLORS.length];
