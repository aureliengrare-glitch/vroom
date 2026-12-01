/**
 * Pure geometry, gesture disambiguation, and locale-aware formatting helpers
 * for interactive touch/pointer chart scrubbing (iOS Safari PWA + desktop).
 */
import { t } from '../../shared/i18n/runtime.ts';
import { formatDate, formatDateTime } from './format.ts';

/** Movement threshold (CSS px) before locking a touch gesture to horizontal scrub vs vertical scroll. */
export const SCRUB_THRESHOLD_PX = 8;

/** Delay (ms) before a stationary press-and-hold enters scrub mode on touch/pen. */
export const HOLD_SCRUB_DELAY_MS = 160;

export type GestureMode = 'idle' | 'pending' | 'scrubbing' | 'scrolling';

export interface RectLike {
  left: number;
  width: number;
}

/**
 * Decide whether pointer movement from the initial touch-down has crossed the threshold
 * into horizontal scrubbing or vertical page scrolling.
 */
export function decideGestureAxis(
  dx: number,
  dy: number,
  thresholdPx = SCRUB_THRESHOLD_PX,
): 'pending' | 'scrubbing' | 'scrolling' {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < thresholdPx && absY < thresholdPx) return 'pending';
  return absX >= absY ? 'scrubbing' : 'scrolling';
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Map a viewport `clientX` into `[0, 1]` across an element's horizontal bounding box. */
export function clientXToRatio(clientX: number, rect: RectLike): number {
  if (!Number.isFinite(rect.width) || rect.width <= 0) return 0;
  return clamp01((clientX - rect.left) / rect.width);
}

/** Map a viewport `clientX` into SVG viewBox X coordinates `[0, viewBoxWidth]`. */
export function clientXToSvgX(clientX: number, rect: RectLike, viewBoxWidth: number): number {
  return clientXToRatio(clientX, rect) * viewBoxWidth;
}

/** Find the index of the coordinate whose `x` is nearest to `svgX` (-1 when empty). */
export function findNearestLinePointIndex(coords: readonly { x: number }[], svgX: number): number {
  if (coords.length === 0) return -1;
  let bestIdx = 0;
  let bestDist = Math.abs((coords[0]?.x ?? 0) - svgX);
  for (let i = 1; i < coords.length; i += 1) {
    const dist = Math.abs((coords[i]?.x ?? 0) - svgX);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Find the bar slot index `[0, count - 1]` containing `svgX` within `[padL, padL + plotW]`. */
export function findNearestBarIndex(count: number, svgX: number, padL: number, plotW: number): number {
  if (count <= 0 || plotW <= 0) return -1;
  const clamped = Math.min(padL + plotW, Math.max(padL, svgX));
  const step = plotW / count;
  return Math.min(count - 1, Math.max(0, Math.floor((clamped - padL) / step)));
}

/** Find the stacked share-bar segment index `[0, weights.length - 1]` at horizontal `ratio` in `[0, 1]`. */
export function findNearestShareSegmentIndex(weights: readonly number[], ratio: number): number {
  if (weights.length === 0) return -1;
  const total = weights.reduce((sum, w) => sum + (Number.isFinite(w) && w > 0 ? w : 0), 0);
  if (total <= 0) return -1;
  const target = clamp01(ratio) * total;
  let cumulative = 0;
  for (let i = 0; i < weights.length; i += 1) {
    const w = weights[i] ?? 0;
    cumulative += Number.isFinite(w) && w > 0 ? w : 0;
    if (target <= cumulative || i === weights.length - 1) return i;
  }
  return weights.length - 1;
}

/** Horizontal center of segment `index` as a percentage `[0, 100]` of the share bar width. */
export function shareSegmentAnchorPct(weights: readonly number[], index: number): number {
  if (index < 0 || index >= weights.length) return 50;
  const total = weights.reduce((sum, w) => sum + (Number.isFinite(w) && w > 0 ? w : 0), 0);
  if (total <= 0) return 50;
  let before = 0;
  for (let i = 0; i < index; i += 1) {
    const w = weights[i] ?? 0;
    before += Number.isFinite(w) && w > 0 ? w : 0;
  }
  const current = weights[index] ?? 0;
  const center = before + (Number.isFinite(current) && current > 0 ? current : 0) / 2;
  return (center / total) * 100;
}

/**
 * Compute horizontal positioning for a floating tooltip anchored at `anchorPct` (`0..100`).
 * Pairing `left: p%` with `transform: translateX(-p%)` glides smoothly from flush-left at 0%
 * through centered at 50% to flush-right at 100%, keeping the tooltip inside the chart bounds.
 */
export function tooltipPositionStyle(anchorPct: number): { left: string; transform: string } {
  const p = Math.min(100, Math.max(0, Number.isFinite(anchorPct) ? anchorPct : 50));
  return {
    left: `${p.toFixed(2)}%`,
    transform: `translateX(${(-p).toFixed(2)}%)`,
  };
}

/** Convert an ISO week key (`YYYY-Www`) to its Monday at 12:00 UTC so timezone formatting stays on that day. */
export function isoWeekStartIso(isoWeekKey: string): string | null {
  const match = /^(\d{4})-W(\d{2})$/.exec(isoWeekKey);
  if (!match) return null;
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (!Number.isInteger(year) || !Number.isInteger(week) || week < 1 || week > 53) return null;
  const jan4 = new Date(Date.UTC(year, 0, 4, 12, 0, 0));
  const jan4Day = jan4.getUTCDay() || 7; // Monday = 1 .. Sunday = 7
  const week1MondayMs = jan4.getTime() - (jan4Day - 1) * 86_400_000;
  const targetMonday = new Date(week1MondayMs + (week - 1) * 7 * 86_400_000);
  return targetMonday.toISOString();
}

/** Format a `LineChart` timestamp using the active locale's date or date+time formatter. */
export function formatLineTimestamp(ts: number, style: 'date' | 'datetime' = 'date'): string {
  if (!Number.isFinite(ts)) return formatDate(null);
  const iso = new Date(ts).toISOString();
  return style === 'datetime' ? formatDateTime(iso) : formatDate(iso);
}

/**
 * Format a `BarChart` bucket's date or week period using the active locale.
 * - `YYYY-MM-DD` keys -> localized full date (`formatDate`).
 * - `YYYY-Www` keys -> localized week label + week start date (`stats.weekPeriod`).
 * - Any other key -> `bucket.label`.
 */
export function formatBucketPeriod(
  bucket: { key: string; label: string },
  translateWeek: (week: string, date: string) => string = (week, date) => t('stats.weekPeriod', { week, date }),
): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(bucket.key)) {
    return formatDate(`${bucket.key}T12:00:00Z`);
  }
  const weekMatch = /^(\d{4})-W(\d{2})$/.exec(bucket.key);
  if (weekMatch) {
    const mondayIso = isoWeekStartIso(bucket.key);
    const weekNum = weekMatch[2] ?? bucket.label;
    if (mondayIso) {
      return translateWeek(weekNum, formatDate(mondayIso));
    }
  }
  return bucket.label;
}
