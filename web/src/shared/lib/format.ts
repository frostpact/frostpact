/** All times are shown in UTC, like the bot and the game reset. */
export const LOCALE = 'en-GB';
const CURRENCY = 'EUR';
const dtf = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', ...o });
export const fmtDate = (d: Date | string) =>
  dtf({ day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d));
export const fmtDateShort = (d: Date | string) => dtf({ day: 'numeric', month: 'short' }).format(new Date(d));
export const fmtWeekday = (d: Date | string) =>
  dtf({ weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(d));
export const fmtTime = (d: Date | string) =>
  dtf({ hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d)) + ' UTC';
export const fmtDateTime = (d: Date | string) => `${fmtDate(d)}, ${fmtTime(d)}`;
export const fmtMoney = (n: number, currency = CURRENCY) =>
  new Intl.NumberFormat(LOCALE, { style: 'currency', currency }).format(n);
export const fmtNum = (n: number) => new Intl.NumberFormat(LOCALE).format(n);
export const fmtPct = (n: number) => `${Math.round(n)}%`;

/** "now", "3 min ago", "in 2 h", "yesterday", "3 days ago"; past 45 days shows the date. `ref`: the browser's clock. */
export function fmtRelative(d: Date | string, ref: Date = new Date()) {
  const ms = new Date(d).getTime() - ref.getTime();
  const mins = Math.round(ms / 60000);
  if (Math.abs(mins) < 60) return mins === 0 ? 'now' : mins < 0 ? `${-mins} min ago` : `in ${mins} min`;
  const hours = Math.round(ms / 3600000);
  if (Math.abs(hours) < 24) return hours < 0 ? `${-hours} h ago` : `in ${hours} h`;
  const days = Math.round(ms / 86400000);
  if (days === -1) return 'yesterday';
  if (days === 1) return 'tomorrow';
  if (days < -45) return fmtDate(d);
  return days < 0 ? `${-days} days ago` : `in ${days} days`;
}

/** Furnace as the bot shows it (src/modules/members/rules.ts): F1-F30, then FC1-FC10 every 5 raw levels (35 = FC1). */
export function fmtFurnace(level: number | null): string {
  if (level === null) return '?';
  if (level <= 30) return `F${level}`;
  const fc = Math.floor((level - 30) / 5);
  return fc >= 1 ? `FC${Math.min(fc, 10)}` : `F30`;
}
/** Sort key for furnace columns. */
export const furnaceSortValue = (level: number | null) => level ?? -1;
/** "FrostyChief" -> "FR", "Ice Breaker" -> "IB" */
export const initials = (name: string) => {
  const w = name
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return ((w.length > 1 ? w[0][0] + w[1][0] : (w[0] ?? '?').slice(0, 2)) || '?').toUpperCase();
};
