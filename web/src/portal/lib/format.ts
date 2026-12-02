/** The furnace as the game shows it: F1–F30, then FC1… every 5 raw levels (35 = FC1, 80 = FC10). */
export function furnaceLabel(level: number | null): string | null {
  if (level === null || !Number.isInteger(level) || level < 1) return null;
  if (level <= 30) return `F${level}`;
  const fc = Math.floor((level - 30) / 5);
  return fc === 0 ? 'F30' : `FC${fc}`;
}
