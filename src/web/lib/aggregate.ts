import { toNumber } from '../../shared/units.ts';
import type { Charge, TelemetryEvent, Trip } from '../../shared/upstream-types.ts';
import { getTimeZone } from './format.ts';

export interface BucketPoint {
  key: string;
  label: string;
  value: number;
}

export interface TimeSeriesPoint {
  ts: number;
  value: number;
}

/** Extract local calendar date (YYYY, MM, DD) in the configured time zone. */
export function madridYmd(epochMs: number): { year: number; month: number; day: number; key: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: getTimeZone(),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(epochMs));
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? '1970');
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? '1');
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? '1');
  const key = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, key };
}

/** Compute ISO week key (e.g. "2025-W03") and short label ("W03") from the local calendar date. */
export function madridIsoWeek(epochMs: number): { key: string; label: string } {
  const { year, month, day } = madridYmd(epochMs);
  // Treat the local Europe/Madrid calendar date as a UTC date to compute ISO week purely on calendar days.
  const d = new Date(Date.UTC(year, month - 1, day));
  const dayNum = d.getUTCDay() || 7; // Monday = 1 .. Sunday = 7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum); // Thursday of the same ISO week
  const isoYear = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  const w = String(weekNo).padStart(2, '0');
  return { key: `${isoYear}-W${w}`, label: `W${w}` };
}

function addCalendarDaysUtc(year: number, month: number, day: number, delta: number): Date {
  const d = new Date(Date.UTC(year, month - 1, day + delta));
  return d;
}

/** Kilometres driven per local calendar day over the last `days` days (oldest to newest). */
export function kmPerDay(trips: readonly Trip[], days = 14, now = Date.now()): BucketPoint[] {
  const totals = new Map<string, number>();
  for (const trip of trips) {
    if (typeof trip.distance_km !== 'number' || !Number.isFinite(trip.distance_km)) continue;
    const ms = Date.parse(trip.started_at);
    if (!Number.isFinite(ms)) continue;
    const { key } = madridYmd(ms);
    totals.set(key, (totals.get(key) ?? 0) + trip.distance_km);
  }

  const today = madridYmd(now);
  const result: BucketPoint[] = [];
  for (let offset = -(days - 1); offset <= 0; offset += 1) {
    const d = addCalendarDaysUtc(today.year, today.month, today.day, offset);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const key = `${y}-${m}-${dd}`;
    result.push({
      key,
      label: `${dd}/${m}`,
      value: Math.round((totals.get(key) ?? 0) * 10) / 10,
    });
  }
  return result;
}

function lastIsoWeeks(weeks: number, now: number): { key: string; label: string }[] {
  const today = madridYmd(now);
  const anchor = new Date(Date.UTC(today.year, today.month - 1, today.day));
  const seen = new Set<string>();
  const out: { key: string; label: string }[] = [];
  for (let i = 0; i < weeks; i += 1) {
    const d = new Date(anchor.getTime() - i * 7 * 86_400_000);
    // Use noon UTC so the local date never shifts across midnight for the anchor day.
    const w = madridIsoWeek(d.getTime() + 12 * 3_600_000);
    if (!seen.has(w.key)) {
      seen.add(w.key);
      out.push(w);
    }
  }
  return out.reverse();
}

/** Kilometres driven per ISO week (configured time zone) over the last `weeks` weeks. */
export function kmPerWeek(trips: readonly Trip[], weeks = 12, now = Date.now()): BucketPoint[] {
  const totals = new Map<string, number>();
  for (const trip of trips) {
    if (typeof trip.distance_km !== 'number' || !Number.isFinite(trip.distance_km)) continue;
    const ms = Date.parse(trip.started_at);
    if (!Number.isFinite(ms)) continue;
    const { key } = madridIsoWeek(ms);
    totals.set(key, (totals.get(key) ?? 0) + trip.distance_km);
  }
  return lastIsoWeeks(weeks, now).map((w) => ({
    key: w.key,
    label: w.label,
    value: Math.round((totals.get(w.key) ?? 0) * 10) / 10,
  }));
}

/** Energy added (kWh) per ISO week (configured time zone) over the last `weeks` weeks. */
export function kwhPerWeek(charges: readonly Charge[], weeks = 12, now = Date.now()): BucketPoint[] {
  const totals = new Map<string, number>();
  for (const charge of charges) {
    if (typeof charge.energy_added_kwh !== 'number' || !Number.isFinite(charge.energy_added_kwh)) continue;
    const ms = Date.parse(charge.started_at);
    if (!Number.isFinite(ms)) continue;
    const { key } = madridIsoWeek(ms);
    totals.set(key, (totals.get(key) ?? 0) + charge.energy_added_kwh);
  }
  return lastIsoWeeks(weeks, now).map((w) => ({
    key: w.key,
    label: w.label,
    value: Math.round((totals.get(w.key) ?? 0) * 10) / 10,
  }));
}

/** Chronological SOC series from newest-first /api/events rows. */
export function socSeries(events: readonly TelemetryEvent[]): TimeSeriesPoint[] {
  const pts: TimeSeriesPoint[] = [];
  for (const ev of events) {
    const ts = Date.parse(ev.ts);
    const value = toNumber(ev.value_num, ev.value_text);
    if (!Number.isFinite(ts) || value === null) continue;
    pts.push({ ts, value });
  }
  pts.sort((a, b) => a.ts - b.ts);
  return pts;
}
