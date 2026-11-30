import { CHARGER_CLASSES, type ChargerClass, chargeCost, classifyCharge } from '../../shared/charging.ts';
import { type MessageKey, t } from '../../shared/i18n/runtime.ts';
import type { AppSettings, ChargeCostOverride } from '../../shared/settings.ts';
import { toNumber } from '../../shared/units.ts';
import type {
  BatteryDay,
  Charge,
  ParkingCause,
  ParkingSession,
  TelemetryEvent,
  Trip,
} from '../../shared/upstream-types.ts';
import { formatMonthKey, getTimeZone } from './format.ts';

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

export interface MonthlySourceShare {
  cls: ChargerClass;
  kwh: number;
  pct: number;
  cost: number | null;
  sessions: number;
}

export interface MonthlySummary {
  key: string; // YYYY-MM
  label: string;
  distanceKm: number;
  tripCount: number;
  energyUsedKwh: number;
  avgWhPerKm: number | null;
  energyChargedKwh: number;
  chargeCount: number;
  totalCost: number | null;
  pricedCharges: number;
  currency: string;
  shares: Record<ChargerClass, MonthlySourceShare>;
  /** Assisted-driving km in this month (null when no trips reported assisted-driving data). */
  assistedKm: number | null;
  /** Assisted-driving share of driven km over trips with assisted data (0..100). */
  assistedPct: number | null;
}

/** True only when at least one trip has recorded assisted-driving telemetry. */
export function hasAnyAssistedDriving(trips: readonly Trip[]): boolean {
  return trips.some((t) => typeof t.assisted_km === 'number' && Number.isFinite(t.assisted_km));
}

export const PARKING_CAUSES: readonly ParkingCause[] = ['sentry', 'climate', 'overheat_protection', 'standby'];

const PARKING_CAUSE_KEYS: Record<ParkingCause, MessageKey> = {
  sentry: 'trips.causeSentry',
  climate: 'trips.causeClimate',
  overheat_protection: 'trips.causeOverheat',
  standby: 'trips.causeStandby',
};

export function parkingCauseLabel(cause: ParkingCause): string {
  return t(PARKING_CAUSE_KEYS[cause]);
}

/** @deprecated English snapshot; use parkingCauseLabel() */
export const PARKING_CAUSE_LABEL: Record<ParkingCause, string> = {
  sentry: 'Sentry',
  climate: 'Climate',
  overheat_protection: 'Overheat protect',
  standby: 'Standby',
};

export interface ParkingCauseShare {
  cause: ParkingCause;
  kwh: number;
  pct: number;
  sessions: number;
}

export interface MonthlyParkingSummary {
  key: string; // YYYY-MM
  label: string;
  sessionCount: number;
  totalEnergyLostKwh: number;
  totalRangeLostKm: number;
  totalParkedHours: number;
  avgKwhPerDay: number | null;
  avgPctPerDay: number | null;
  byCause: Record<ParkingCause, ParkingCauseShare>;
}

/**
 * Monthly summary over the last `months` local calendar months (newest month first).
 * Combines trip distance, trip energy / Wh/km, charged kWh, charging cost, and charger-type share.
 */
export function monthlyStats(
  trips: readonly Trip[],
  charges: readonly Charge[],
  settings: AppSettings,
  overrides: readonly ChargeCostOverride[],
  months = 6,
  now = Date.now(),
): MonthlySummary[] {
  const today = madridYmd(now);
  const buckets = new Map<
    string,
    {
      year: number;
      month: number;
      distanceKm: number;
      tripCount: number;
      energyUsedKwh: number;
      energyTripKm: number;
      whSamples: number[];
      energyChargedKwh: number;
      chargeCount: number;
      totalCost: number;
      pricedCharges: number;
      assistedKm: number;
      assistedDistKm: number;
      assistedTrips: number;
      byClass: Record<ChargerClass, { kwh: number; cost: number; priced: number; sessions: number }>;
    }
  >();

  const keys: string[] = [];
  for (let i = 0; i < months; i += 1) {
    const d = new Date(Date.UTC(today.year, today.month - 1 - i, 15));
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const key = `${year}-${String(month).padStart(2, '0')}`;
    keys.push(key);
    buckets.set(key, {
      year,
      month,
      distanceKm: 0,
      tripCount: 0,
      energyUsedKwh: 0,
      energyTripKm: 0,
      whSamples: [],
      energyChargedKwh: 0,
      chargeCount: 0,
      totalCost: 0,
      pricedCharges: 0,
      assistedKm: 0,
      assistedDistKm: 0,
      assistedTrips: 0,
      byClass: {
        home: { kwh: 0, cost: 0, priced: 0, sessions: 0 },
        supercharger: { kwh: 0, cost: 0, priced: 0, sessions: 0 },
        dc: { kwh: 0, cost: 0, priced: 0, sessions: 0 },
        ac_other: { kwh: 0, cost: 0, priced: 0, sessions: 0 },
      },
    });
  }

  for (const trip of trips) {
    const ms = Date.parse(trip.started_at);
    if (!Number.isFinite(ms)) continue;
    const { year, month } = madridYmd(ms);
    const bucket = buckets.get(`${year}-${String(month).padStart(2, '0')}`);
    if (!bucket) continue;
    bucket.tripCount += 1;
    const dist = typeof trip.distance_km === 'number' && Number.isFinite(trip.distance_km) ? trip.distance_km : 0;
    bucket.distanceKm += dist;
    if (typeof trip.energy_used_kwh === 'number' && Number.isFinite(trip.energy_used_kwh)) {
      bucket.energyUsedKwh += trip.energy_used_kwh;
      if (dist > 0) bucket.energyTripKm += dist;
    }
    if (typeof trip.wh_per_km === 'number' && Number.isFinite(trip.wh_per_km)) {
      bucket.whSamples.push(trip.wh_per_km);
    }
    if (typeof trip.assisted_km === 'number' && Number.isFinite(trip.assisted_km)) {
      bucket.assistedKm += trip.assisted_km;
      bucket.assistedTrips += 1;
      if (dist > 0) bucket.assistedDistKm += dist;
    }
  }

  for (const charge of charges) {
    const ms = Date.parse(charge.started_at);
    if (!Number.isFinite(ms)) continue;
    const { year, month } = madridYmd(ms);
    const bucket = buckets.get(`${year}-${String(month).padStart(2, '0')}`);
    if (!bucket) continue;
    bucket.chargeCount += 1;
    const kwh =
      typeof charge.energy_added_kwh === 'number' && Number.isFinite(charge.energy_added_kwh)
        ? charge.energy_added_kwh
        : 0;
    bucket.energyChargedKwh += kwh;
    const cls = classifyCharge(charge, settings) ?? 'ac_other';
    const slot = bucket.byClass[cls];
    slot.kwh += kwh;
    slot.sessions += 1;
    const cost = chargeCost(charge, settings, overrides);
    if (cost !== null) {
      bucket.totalCost += cost.amount;
      bucket.pricedCharges += 1;
      slot.cost += cost.amount;
      slot.priced += 1;
    }
  }

  return keys.flatMap((key) => {
    const b = buckets.get(key);
    if (!b) return [];
    const avgWhPerKm =
      b.energyTripKm > 0 && b.energyUsedKwh > 0
        ? Math.round((b.energyUsedKwh * 1000) / b.energyTripKm)
        : b.whSamples.length > 0
          ? Math.round(b.whSamples.reduce((acc, v) => acc + v, 0) / b.whSamples.length)
          : null;
    const shares = {} as Record<ChargerClass, MonthlySourceShare>;
    for (const cls of CHARGER_CLASSES) {
      const slot = b.byClass[cls];
      shares[cls] = {
        cls,
        kwh: Math.round(slot.kwh * 10) / 10,
        pct: b.energyChargedKwh > 0 ? Math.round((slot.kwh / b.energyChargedKwh) * 100) : 0,
        cost: slot.priced > 0 ? Math.round(slot.cost * 100) / 100 : null,
        sessions: slot.sessions,
      };
    }
    return {
      key,
      label: formatMonthKey(b.year, b.month),
      distanceKm: Math.round(b.distanceKm * 10) / 10,
      tripCount: b.tripCount,
      energyUsedKwh: Math.round(b.energyUsedKwh * 10) / 10,
      avgWhPerKm,
      energyChargedKwh: Math.round(b.energyChargedKwh * 10) / 10,
      chargeCount: b.chargeCount,
      totalCost: b.pricedCharges > 0 ? Math.round(b.totalCost * 100) / 100 : null,
      pricedCharges: b.pricedCharges,
      currency: settings.currency,
      shares,
      assistedKm: b.assistedTrips > 0 ? Math.round(b.assistedKm * 10) / 10 : null,
      assistedPct:
        b.assistedTrips > 0 && b.assistedDistKm > 0
          ? Math.min(100, Math.round((b.assistedKm / b.assistedDistKm) * 1000) / 10)
          : null,
    };
  });
}

/** Monthly parking (idle/phantom) drain summary over the last `months` local calendar months. */
export function monthlyParkingStats(
  sessions: readonly ParkingSession[],
  months = 6,
  now = Date.now(),
): MonthlyParkingSummary[] {
  const today = madridYmd(now);
  const buckets = new Map<
    string,
    {
      year: number;
      month: number;
      sessionCount: number;
      totalEnergyLostKwh: number;
      totalRangeLostKm: number;
      totalDurationS: number;
      weightedPctDays: number;
      weightedPctWeight: number;
      byCause: Record<ParkingCause, { kwh: number; sessions: number }>;
    }
  >();

  const keys: string[] = [];
  for (let i = 0; i < months; i += 1) {
    const d = new Date(Date.UTC(today.year, today.month - 1 - i, 15));
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const key = `${year}-${String(month).padStart(2, '0')}`;
    keys.push(key);
    buckets.set(key, {
      year,
      month,
      sessionCount: 0,
      totalEnergyLostKwh: 0,
      totalRangeLostKm: 0,
      totalDurationS: 0,
      weightedPctDays: 0,
      weightedPctWeight: 0,
      byCause: {
        sentry: { kwh: 0, sessions: 0 },
        climate: { kwh: 0, sessions: 0 },
        overheat_protection: { kwh: 0, sessions: 0 },
        standby: { kwh: 0, sessions: 0 },
      },
    });
  }

  for (const s of sessions) {
    const ms = Date.parse(s.started_at);
    if (!Number.isFinite(ms)) continue;
    const { year, month } = madridYmd(ms);
    const bucket = buckets.get(`${year}-${String(month).padStart(2, '0')}`);
    if (!bucket) continue;
    bucket.sessionCount += 1;
    const kwh = typeof s.energy_lost_kwh === 'number' && Number.isFinite(s.energy_lost_kwh) ? s.energy_lost_kwh : 0;
    const km = typeof s.range_lost_km === 'number' && Number.isFinite(s.range_lost_km) ? s.range_lost_km : 0;
    const durS =
      typeof s.duration_s === 'number' && Number.isFinite(s.duration_s) && s.duration_s > 0 ? s.duration_s : 0;
    bucket.totalEnergyLostKwh += kwh;
    bucket.totalRangeLostKm += km;
    bucket.totalDurationS += durS;
    if (typeof s.drain_pct_per_day === 'number' && Number.isFinite(s.drain_pct_per_day) && durS > 0) {
      bucket.weightedPctDays += s.drain_pct_per_day * durS;
      bucket.weightedPctWeight += durS;
    }
    const cause: ParkingCause = s.likely_cause ?? 'standby';
    bucket.byCause[cause].kwh += kwh;
    bucket.byCause[cause].sessions += 1;
  }

  return keys.flatMap((key) => {
    const b = buckets.get(key);
    if (!b) return [];
    const totalDays = b.totalDurationS / 86_400;
    const byCause = {} as Record<ParkingCause, ParkingCauseShare>;
    for (const cause of PARKING_CAUSES) {
      const slot = b.byCause[cause];
      byCause[cause] = {
        cause,
        kwh: Math.round(slot.kwh * 10) / 10,
        pct: b.totalEnergyLostKwh > 0 ? Math.round((slot.kwh / b.totalEnergyLostKwh) * 100) : 0,
        sessions: slot.sessions,
      };
    }
    return {
      key,
      label: formatMonthKey(b.year, b.month),
      sessionCount: b.sessionCount,
      totalEnergyLostKwh: Math.round(b.totalEnergyLostKwh * 10) / 10,
      totalRangeLostKm: Math.round(b.totalRangeLostKm * 10) / 10,
      totalParkedHours: Math.round((b.totalDurationS / 3600) * 10) / 10,
      avgKwhPerDay: totalDays > 0 ? Math.round((b.totalEnergyLostKwh / totalDays) * 100) / 100 : null,
      avgPctPerDay: b.weightedPctWeight > 0 ? Math.round((b.weightedPctDays / b.weightedPctWeight) * 100) / 100 : null,
      byCause,
    };
  });
}

/** Chronological battery health series from newest-first /api/battery rows. */
export function batteryHealthSeries(days: readonly BatteryDay[]): {
  rangeAt100: TimeSeriesPoint[];
  nominalPack: TimeSeriesPoint[];
} {
  const rangeAt100: TimeSeriesPoint[] = [];
  const nominalPack: TimeSeriesPoint[] = [];
  for (const day of days) {
    const ts = Date.parse(day.ts);
    if (!Number.isFinite(ts)) continue;
    if (typeof day.range_at_100_km === 'number' && Number.isFinite(day.range_at_100_km)) {
      rangeAt100.push({ ts, value: day.range_at_100_km });
    }
    if (typeof day.nominal_full_pack_kwh === 'number' && Number.isFinite(day.nominal_full_pack_kwh)) {
      nominalPack.push({ ts, value: day.nominal_full_pack_kwh });
    }
  }
  rangeAt100.sort((a, b) => a.ts - b.ts);
  nominalPack.sort((a, b) => a.ts - b.ts);
  return { rangeAt100, nominalPack };
}
