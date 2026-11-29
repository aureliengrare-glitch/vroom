import { hoursToMinutes, milesToKm, mphToKmh, toNumber } from './units.ts';
import type { IsoUtc, LatestSignal } from './upstream-types.ts';

/**
 * Signal names emitted by the ingestor in /latest and /events.
 * Raw units are noted; conversion to metric happens in parseLatest() via shared/units.ts.
 */
export const SIGNAL = {
  acChargingEnergyIn: 'ACChargingEnergyIn', // kWh
  acChargingPower: 'ACChargingPower', // kW
  batteryLevel: 'BatteryLevel', // %
  chargeLimitSoc: 'ChargeLimitSoc', // %
  chargeState: 'ChargeState', // "Idle", ...
  dcChargingEnergyIn: 'DCChargingEnergyIn', // kWh
  dcChargingPower: 'DCChargingPower', // kW
  detailedChargeState: 'DetailedChargeState', // "DetailedChargeStateDisconnected" | ...Charging | ...Complete ...
  destinationLocation: 'DestinationLocation', // value_text JSON {"latitude":..,"longitude":..}, "" when no destination
  destinationName: 'DestinationName', // text, "" when no destination
  expectedEnergyPercentAtTripArrival: 'ExpectedEnergyPercentAtTripArrival', // %, absent when no destination
  fastChargerPresent: 'FastChargerPresent', // "True" | "False"
  gear: 'Gear', // "ShiftStateP|R|N|D"
  insideTemp: 'InsideTemp', // °C
  outsideTemp: 'OutsideTemp', // °C
  location: 'Location', // value_text JSON {"latitude":..,"longitude":..}
  locked: 'Locked', // "True" | "False"
  milesToArrival: 'MilesToArrival', // MILES, absent when no destination
  minutesToArrival: 'MinutesToArrival', // minutes, absent when no destination
  odometer: 'Odometer', // MILES
  routeTrafficMinutesDelay: 'RouteTrafficMinutesDelay', // minutes, absent when no destination
  sentryMode: 'SentryMode', // "SentryModeStateOff|Idle|Armed|Aware|Panic|Quiet"
  soc: 'Soc', // %
  timeToFullCharge: 'TimeToFullCharge', // hours, may be empty
  vehicleSpeed: 'VehicleSpeed', // mph (assumed; labelled km/h after conversion)
  version: 'Version', // firmware string
  estBatteryRange: 'EstBatteryRange', // MILES, may be absent
  connectivity: 'connectivity', // value_text JSON
} as const;

/** Signals whose name starts with this prefix carry a JSON list of active alerts in value_text. */
export const ALERT_SIGNAL_PREFIX = 'alert:';

export type Gear = 'P' | 'R' | 'N' | 'D';
export type SentryState = 'Off' | 'Idle' | 'Armed' | 'Aware' | 'Panic' | 'Quiet';
export type ChargeKind = 'AC' | 'DC';

export interface LatLon {
  lat: number;
  lon: number;
}

/** Active navigation destination. A null member means that signal was absent or invalid. */
export interface Destination {
  /** DestinationName. */
  name: string | null;
  /** DestinationLocation. */
  location: LatLon | null;
}

/** A parsed value plus the time the ingestor last updated it. */
export interface Timed<T> {
  value: T;
  updatedAt: IsoUtc;
}

/**
 * View model for the Live screen. Every field is optional/nullable: a missing signal
 * must render as "—", never crash. All values are metric.
 */
export interface LiveStatus {
  vin: string;
  /** Prefer Soc, fall back to BatteryLevel. Percent 0..100. */
  batteryPercent: Timed<number> | null;
  chargeLimitPercent: Timed<number> | null;
  rangeKm: Timed<number> | null;
  /** Raw ChargeState text, e.g. "Idle". */
  chargeState: Timed<string> | null;
  /** DetailedChargeState without the "DetailedChargeState" prefix, e.g. "Charging". */
  detailedChargeState: Timed<string> | null;
  isCharging: boolean;
  /** max(AC, DC) power in kW while charging, else null. */
  chargePowerKw: Timed<number> | null;
  chargeKind: ChargeKind | null;
  minutesToFull: Timed<number> | null;
  locked: Timed<boolean> | null;
  sentry: Timed<SentryState> | null;
  insideTempC: Timed<number> | null;
  outsideTempC: Timed<number> | null;
  gear: Timed<Gear> | null;
  speedKmh: Timed<number> | null;
  odometerKm: Timed<number> | null;
  firmware: Timed<string> | null;
  location: Timed<LatLon> | null;
  /** Null when not navigating (neither a valid DestinationName nor a valid DestinationLocation). */
  destination: Destination | null;
  /** MinutesToArrival. */
  minutesToArrival: Timed<number> | null;
  /** MilesToArrival, in km. */
  distanceToArrivalKm: Timed<number> | null;
  /** ExpectedEnergyPercentAtTripArrival. */
  expectedArrivalPercent: Timed<number> | null;
  /** RouteTrafficMinutesDelay. */
  trafficDelayMinutes: Timed<number> | null;
  /** Flattened alert names from all alert:* signals. */
  alerts: string[];
  /** Max updated_at over all signals; drives "il y a 2 min". */
  lastUpdate: IsoUtc | null;
}

const VALID_GEARS = new Set<string>(['P', 'R', 'N', 'D']);
const VALID_SENTRY = new Set<string>(['Off', 'Idle', 'Armed', 'Aware', 'Panic', 'Quiet']);
/** value_text kept by an ingestor that stores a Tesla `invalid` Value verbatim, e.g. '{"invalid":true}'. */
const INVALID_TEXT = /^\{\s*"?invalid"?\s*:\s*(true|false)\s*\}$/i;

function parseBool(row: LatestSignal | undefined): Timed<boolean> | null {
  if (!row) return null;
  const text = row.value_text?.trim().toLowerCase();
  if (text === 'true' || row.value_num === 1) return { value: true, updatedAt: row.updated_at };
  if (text === 'false' || row.value_num === 0) return { value: false, updatedAt: row.updated_at };
  return null;
}

function parseText(row: LatestSignal | undefined): Timed<string> | null {
  if (!row || typeof row.value_text !== 'string') return null;
  const trimmed = row.value_text.trim();
  if (trimmed === '' || INVALID_TEXT.test(trimmed)) return null;
  return { value: trimmed, updatedAt: row.updated_at };
}

function parseNum(row: LatestSignal | undefined): Timed<number> | null {
  if (!row) return null;
  const n = toNumber(row.value_num, row.value_text);
  return n === null ? null : { value: n, updatedAt: row.updated_at };
}

function mapTimed<A, B>(t: Timed<A> | null, fn: (v: A) => B | null): Timed<B> | null {
  if (!t) return null;
  const mapped = fn(t.value);
  return mapped === null ? null : { value: mapped, updatedAt: t.updatedAt };
}

function parseLocation(row: LatestSignal | undefined): Timed<LatLon> | null {
  if (!row || typeof row.value_text !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(row.value_text);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    const lat = typeof obj.latitude === 'number' ? obj.latitude : Number.NaN;
    const lon = typeof obj.longitude === 'number' ? obj.longitude : Number.NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return { value: { lat, lon }, updatedAt: row.updated_at };
  } catch {
    return null;
  }
}

/** The destination is present as soon as its name or its coordinates are. */
function parseDestination(
  nameRow: LatestSignal | undefined,
  locationRow: LatestSignal | undefined,
): Destination | null {
  const name = parseText(nameRow);
  const location = parseLocation(locationRow);
  if (!name && !location) return null;
  return { name: name?.value ?? null, location: location?.value ?? null };
}

function parseAlerts(rows: readonly LatestSignal[]): string[] {
  const alerts: string[] = [];
  for (const row of rows) {
    if (!row.signal_name.startsWith(ALERT_SIGNAL_PREFIX)) continue;
    if (typeof row.value_text !== 'string') continue;
    try {
      const parsed: unknown = JSON.parse(row.value_text);
      if (!Array.isArray(parsed)) continue;
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim() !== '') {
          alerts.push(item.trim());
        } else if (item && typeof item === 'object' && 'name' in item) {
          const name = (item as Record<string, unknown>).name;
          if (typeof name === 'string' && name.trim() !== '') {
            alerts.push(name.trim());
          }
        }
      }
    } catch {
      // Ignore malformed alert JSON
    }
  }
  return alerts;
}

function stripPrefix(value: string, prefix: string): string {
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

/**
 * Build a LiveStatus from /latest rows. Must be total: unknown signals are ignored,
 * malformed values (bad JSON, non-numeric text) become null.
 */
export function parseLatest(vin: string, rows: readonly LatestSignal[]): LiveStatus {
  const byName = new Map<string, LatestSignal>();
  let lastUpdate: IsoUtc | null = null;
  let lastUpdateMs = Number.NEGATIVE_INFINITY;

  for (const row of rows) {
    byName.set(row.signal_name, row);
    if (typeof row.updated_at === 'string' && row.updated_at.length > 0) {
      const ms = Date.parse(row.updated_at);
      if (Number.isFinite(ms)) {
        if (ms > lastUpdateMs) {
          lastUpdateMs = ms;
          lastUpdate = row.updated_at;
        }
      } else if (lastUpdate === null) {
        lastUpdate = row.updated_at;
      }
    }
  }

  const batteryPercent = parseNum(byName.get(SIGNAL.soc)) ?? parseNum(byName.get(SIGNAL.batteryLevel));
  const chargeLimitPercent = parseNum(byName.get(SIGNAL.chargeLimitSoc));
  const rangeKm = mapTimed(parseNum(byName.get(SIGNAL.estBatteryRange)), milesToKm);

  const chargeState = parseText(byName.get(SIGNAL.chargeState));
  const detailedChargeState = mapTimed(parseText(byName.get(SIGNAL.detailedChargeState)), (v) => {
    const stripped = stripPrefix(v, 'DetailedChargeState');
    return stripped === '' ? null : stripped;
  });

  const isCharging =
    Boolean(detailedChargeState?.value.endsWith('Charging')) || chargeState?.value.toLowerCase() === 'charging';

  const acPower = parseNum(byName.get(SIGNAL.acChargingPower));
  const dcPower = parseNum(byName.get(SIGNAL.dcChargingPower));
  const fastChargerPresent = parseBool(byName.get(SIGNAL.fastChargerPresent));

  let chargePowerKw: Timed<number> | null = null;
  let chargeKind: ChargeKind | null = null;
  if (isCharging) {
    if (acPower && dcPower) {
      chargePowerKw = dcPower.value >= acPower.value ? dcPower : acPower;
    } else {
      chargePowerKw = dcPower ?? acPower;
    }
    chargeKind = fastChargerPresent?.value === true || (dcPower !== null && dcPower.value > 0) ? 'DC' : 'AC';
  }

  const minutesToFull = mapTimed(parseNum(byName.get(SIGNAL.timeToFullCharge)), hoursToMinutes);
  const locked = parseBool(byName.get(SIGNAL.locked));

  const sentry = mapTimed(parseText(byName.get(SIGNAL.sentryMode)), (v) => {
    const stripped = stripPrefix(v, 'SentryModeState');
    return VALID_SENTRY.has(stripped) ? (stripped as SentryState) : null;
  });

  const insideTempC = parseNum(byName.get(SIGNAL.insideTemp));
  const outsideTempC = parseNum(byName.get(SIGNAL.outsideTemp));

  const gear = mapTimed(parseText(byName.get(SIGNAL.gear)), (v) => {
    const stripped = stripPrefix(v, 'ShiftState');
    return VALID_GEARS.has(stripped) ? (stripped as Gear) : null;
  });

  const speedKmh = mapTimed(parseNum(byName.get(SIGNAL.vehicleSpeed)), mphToKmh);
  const odometerKm = mapTimed(parseNum(byName.get(SIGNAL.odometer)), milesToKm);
  const firmware = parseText(byName.get(SIGNAL.version));
  const location = parseLocation(byName.get(SIGNAL.location));
  const destination = parseDestination(byName.get(SIGNAL.destinationName), byName.get(SIGNAL.destinationLocation));
  const minutesToArrival = parseNum(byName.get(SIGNAL.minutesToArrival));
  const distanceToArrivalKm = mapTimed(parseNum(byName.get(SIGNAL.milesToArrival)), milesToKm);
  const expectedArrivalPercent = parseNum(byName.get(SIGNAL.expectedEnergyPercentAtTripArrival));
  const trafficDelayMinutes = parseNum(byName.get(SIGNAL.routeTrafficMinutesDelay));
  const alerts = parseAlerts(rows);

  return {
    vin,
    batteryPercent,
    chargeLimitPercent,
    rangeKm,
    chargeState,
    detailedChargeState,
    isCharging,
    chargePowerKw,
    chargeKind,
    minutesToFull,
    locked,
    sentry,
    insideTempC,
    outsideTempC,
    gear,
    speedKmh,
    odometerKm,
    firmware,
    location,
    destination,
    minutesToArrival,
    distanceToArrivalKm,
    expectedArrivalPercent,
    trafficDelayMinutes,
    alerts,
    lastUpdate,
  };
}
