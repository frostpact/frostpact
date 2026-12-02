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
/** Colours for avatars and categories, picked deterministically (e.g. idx = sum of the char codes % length). */
export const AVATAR_COLORS = [
  '#062B4C',
  '#1FB27A',
  '#6366F1',
  '#F59E0B',
  '#EC4899',
  '#0EA5E9',
  '#8B5CF6',
  '#EF4444',
  '#14B8A6',
];
export const avatarColor = (key: string) =>
  AVATAR_COLORS[[...key].reduce((s, ch) => s + ch.charCodeAt(0), 0) % AVATAR_COLORS.length];
