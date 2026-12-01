/**
 * Pure formatting helpers for the Tesla Fleet API usage card on Stats.
 * Tesla bills in USD, so amounts always render in USD with the user's locale number format.
 */

export type UsageTone = 'accent' | 'warn' | 'danger';

export type UsagePercentDisplay =
  | { kind: 'zero'; value: 0 }
  | { kind: 'underOne'; value: null }
  | { kind: 'rounded'; value: number };

/** Teal under 80%, amber 80..99%, red at 100% and above. */
export function usageTone(pct: number): UsageTone {
  if (!Number.isFinite(pct) || pct < 80) return 'accent';
  if (pct < 100) return 'warn';
  return 'danger';
}

/** Clamped visual bar width percentage in [0, 100]. */
export function usageBarWidthPct(pct: number): number {
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  if (pct >= 100) return 100;
  return pct;
}

/**
 * Sensible percentage display threshold:
 * - Truly zero (<= 0 or non-finite): 0%
 * - Strictly between 0 and 1%: "less than 1%" (never rounds down to 0%)
 * - >= 1%: rounded integer (e.g. 6%, 80%, 125%)
 */
export function classifyUsagePercent(pct: number): UsagePercentDisplay {
  if (!Number.isFinite(pct) || pct <= 0) return { kind: 'zero', value: 0 };
  if (pct < 1) return { kind: 'underOne', value: null };
  return { kind: 'rounded', value: Math.round(pct) };
}

/** Format a USD dollar amount using the given BCP 47 locale's number conventions. */
export function formatUsd(amount: number, locale = 'en-US'): string {
  const safe = Number.isFinite(amount) && amount > 0 ? amount : 0;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safe);
  } catch {
    return `$${safe.toFixed(2)}`;
  }
}

/** Format an integer usage count with locale grouping separators. */
export function formatUsageCount(count: number, locale = 'en-US'): string {
  const safe = Number.isFinite(count) && count > 0 ? Math.round(count) : 0;
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(safe);
  } catch {
    return String(safe);
  }
}
