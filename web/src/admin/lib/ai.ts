import type { AiFeature } from '@api/admin';

/** The name of each AI feature on the panel. */
export const FEATURE_LABEL: Record<AiFeature, string> = { translate: 'Translation', writing: 'Writing help' };

/** US dollars: cents from $0.10, two significant digits below (a translation costs tenths of a cent). */
export function fmtUsd(n: number): string {
  if (n === 0) return '$0';
  if (n >= 1) return `$${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (n >= 0.1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(3)}`;
  if (n >= 0.0001) return `$${Number(n.toPrecision(2))}`;
  return '<$0.0001';
}
