import { t } from './i18n/runtime.ts';
import { firmwareAtLeast, hoursToMinutes, milesToKm, mphToKmh, toNumber } from './units.ts';
import type { IsoUtc, LatestSignal } from './upstream-types.ts';

/**
 * Signal names emitted by the ingestor in /latest and /events.
 * Raw units are noted; conversion to metric happens in parseLatest() via shared/units.ts.
 */
export const SIGNAL = {
  acChargingEnergyIn: 'ACChargingEnergyIn', // kWh
  acChargingPower: 'ACChargingPower', // kW
  batteryHeaterOn: 'BatteryHeaterOn', // "True" | "False"
  batteryLevel: 'BatteryLevel', // %
  cableType: 'ChargingCableType', // "CableTypeIEC|SAE|GB_AC|GB_DC|SNA"
  cabinOverheatProtection: 'CabinOverheatProtectionMode', // "CabinOverheatProtectionModeStateOff|On|FanOnly"
  chargeAmps: 'ChargeAmps', // A (AC line current)
  chargeLimitSoc: 'ChargeLimitSoc', // %
  chargerPhases: 'ChargerPhases', // int
  chargerVoltage: 'ChargerVoltage', // V (noisy)
  chargePortDoorOpen: 'ChargePortDoorOpen', // "True" | "False"
  chargeState: 'ChargeState', // "ChargeStateCharging", ...
  climateKeeperMode: 'ClimateKeeperMode', // "ClimateKeeperModeStateOff|On|Dog|Party"
  dcChargingEnergyIn: 'DCChargingEnergyIn', // kWh
  dcChargingPower: 'DCChargingPower', // kW
  defrostMode: 'DefrostMode', // "DefrostModeStateOff|Normal|Max|AutoDefog"
  destinationLocation: 'DestinationLocation', // value_text JSON {"latitude":..,"longitude":..}, "" when no destination
  destinationName: 'DestinationName', // text, "" when no destination
  detailedChargeState: 'DetailedChargeState', // "DetailedChargeStateDisconnected" | ...Charging | ...Complete ...
  doorState: 'DoorState', // value_text JSON {"DriverFront":bool,...,"TrunkFront":frunk,"TrunkRear":trunk}
  energyRemaining: 'EnergyRemaining', // kWh
  expectedEnergyPercentAtTripArrival: 'ExpectedEnergyPercentAtTripArrival', // %, absent when no destination
  fastChargerPresent: 'FastChargerPresent', // "True" | "False"
  fastChargerType: 'FastChargerType', // "FastChargerSupercharger" | "FastChargerCombo" (CCS) | "FastChargerCHAdeMO" | ...
  fdWindow: 'FdWindow', // "WindowStateClosed|PartiallyOpen|Opened"
  fpWindow: 'FpWindow',
  gear: 'Gear', // "ShiftStateP|R|N|D"
  hoursToChargeTermination: 'EstimatedHoursToChargeTermination', // hours
  hvacAcEnabled: 'HvacACEnabled', // "True" | "False"
  hvacPower: 'HvacPower', // "HvacPowerStateOff|On|Precondition|OverheatProtect"
  insideTemp: 'InsideTemp', // °C
  location: 'Location', // value_text JSON {"latitude":..,"longitude":..}
  locked: 'Locked', // "True" | "False"
  milesSinceReset: 'MilesSinceReset', // MILES, HW4 / firmware 2025.44.25.5+
  milesToArrival: 'MilesToArrival', // MILES, absent when no destination
  minutesToArrival: 'MinutesToArrival', // minutes, absent when no destination
  moduleTempMax: 'ModuleTempMax', // °C thermistor
  moduleTempMin: 'ModuleTempMin', // °C thermistor
  nominalFullPackEnergyKwh: 'NominalFullPackEnergyKwh', // kWh; firmware 2026.32+ (vehicle_data.proto field 263), UI shows empty state if absent
  odometer: 'Odometer', // MILES
  outsideTemp: 'OutsideTemp', // °C
  packCurrent: 'PackCurrent', // A
  packVoltage: 'PackVoltage', // V
  ratedRange: 'RatedRange', // MILES
  rdWindow: 'RdWindow',
  routeTrafficMinutesDelay: 'RouteTrafficMinutesDelay', // minutes, absent when no destination
  rpWindow: 'RpWindow',
  selfDrivingMilesSinceReset: 'SelfDrivingMilesSinceReset', // MILES, HW4 / firmware 2025.44.25.5+
  sentryMode: 'SentryMode', // "SentryModeStateOff|Idle|Armed|Aware|Panic|Quiet"
  soc: 'Soc', // %
  softwareUpdateAvailable: 'SoftwareUpdateAvailable', // "True" | "False"; firmware 2026.32+ (vehicle_data.proto field 266)
  softwareUpdateDownloadPercent: 'SoftwareUpdateDownloadPercentComplete', // %
  softwareUpdateExpectedDurationMinutes: 'SoftwareUpdateExpectedDurationMinutes', // int
  softwareUpdateInProgress: 'SoftwareUpdateInProgress', // "True" | "False"; firmware 2026.32+ (vehicle_data.proto field 267)
  softwareUpdateInstallPercent: 'SoftwareUpdateInstallationPercentComplete', // %
  softwareUpdateScheduledStart: 'SoftwareUpdateScheduledStartTime', // timestamp (see formatTeslaTimestamp)
  softwareUpdateVersion: 'SoftwareUpdateVersion', // text
  timeToFullCharge: 'TimeToFullCharge', // hours, may be empty
  tpmsHardWarnings: 'TpmsHardWarnings', // value_text JSON {"front_left":true,...} (only true corners)
  tpmsPressureFl: 'TpmsPressureFl', // bar
  tpmsPressureFr: 'TpmsPressureFr', // bar
  tpmsPressureRl: 'TpmsPressureRl', // bar
  tpmsPressureRr: 'TpmsPressureRr', // bar
  tpmsSoftWarnings: 'TpmsSoftWarnings', // value_text JSON like tpmsHardWarnings
  vehicleName: 'VehicleName', // nickname from the Tesla app
  vehicleSpeed: 'VehicleSpeed', // MILES PER HOUR (Fleet Telemetry docs); labelled km/h after conversion
  version: 'Version', // firmware string
  estBatteryRange: 'EstBatteryRange', // MILES, may be absent
  connectivity: 'connectivity', // value_text JSON
} as const;

/** Signals whose name starts with this prefix carry a JSON list of active alerts in value_text (legacy). */
export const ALERT_SIGNAL_PREFIX = 'alert:';

export type Gear = 'P' | 'R' | 'N' | 'D';
export type SentryState = 'Off' | 'Idle' | 'Armed' | 'Aware' | 'Panic' | 'Quiet';
export type ChargeKind = 'AC' | 'DC';
export type WindowState = 'Closed' | 'PartiallyOpen' | 'Opened';
export type HvacPower = 'Off' | 'On' | 'Precondition' | 'OverheatProtect';
export type ClimateKeeperMode = 'Off' | 'On' | 'Dog' | 'Party';
export type CabinOverheatProtection = 'Off' | 'On' | 'FanOnly';
export type DefrostMode = 'Off' | 'Normal' | 'Max' | 'AutoDefog';
export type Corner = 'fl' | 'fr' | 'rl' | 'rr';

export interface LatLon {
  lat: number;
  lon: number;
}

/**
 * Parsed navigation destination signals. A null member means that signal was absent or invalid.
 * May hold leftover values after parking; use isActiveNavigation() to check if a route is active.
 */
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

/** Door / trunk states as streamed: true = open. */
export interface DoorStates {
  driverFront: boolean;
  driverRear: boolean;
  passengerFront: boolean;
  passengerRear: boolean;
  /** TrunkFront in the Doors message. */
  frunk: boolean;
  /** TrunkRear in the Doors message. */
  trunk: boolean;
}

export type CornerStates = Record<Corner, boolean>;

/**
 * Security summary. `secure` is null when a needed signal has no data yet: the UI must never
 * claim the car is secure without data. `missing` lists what is missing and `issues` what is open.
 */
export interface SecurityStatus {
  secure: boolean | null;
  locked: Timed<boolean> | null;
  doors: Timed<DoorStates> | null;
  windows: Record<'fd' | 'fp' | 'rd' | 'rp', Timed<WindowState> | null>;
  chargePortOpen: Timed<boolean> | null;
  sentry: Timed<SentryState> | null;
  issues: string[];
  missing: string[];
}

export interface TireStatus {
  pressures: Record<Corner, Timed<number> | null>;
  /** Per corner: true when the car flags a soft / hard warning; null when the signal is absent. */
  softWarnings: Timed<CornerStates> | null;
  hardWarnings: Timed<CornerStates> | null;
}

export interface ClimateStatus {
  insideTempC: Timed<number> | null;
  outsideTempC: Timed<number> | null;
  hvacPower: Timed<HvacPower> | null;
  acEnabled: Timed<boolean> | null;
  keeper: Timed<ClimateKeeperMode> | null;
  cabinOverheatProtection: Timed<CabinOverheatProtection> | null;
  defrost: Timed<DefrostMode> | null;
}

export interface BatteryStatus {
  percent: Timed<number> | null;
  chargeLimitPercent: Timed<number> | null;
  /** EstBatteryRange in km. */
  rangeKm: Timed<number> | null;
  /** RatedRange in km. */
  ratedRangeKm: Timed<number> | null;
  energyRemainingKwh: Timed<number> | null;
  nominalFullPackKwh: Timed<number> | null;
  heaterOn: Timed<boolean> | null;
  moduleTempMinC: Timed<number> | null;
  moduleTempMaxC: Timed<number> | null;
}

export interface ChargingStatus {
  powerKw: Timed<number> | null;
  kind: ChargeKind | null;
  minutesToFull: Timed<number> | null;
  chargerVoltageV: Timed<number> | null;
  chargeAmps: Timed<number> | null;
  phases: Timed<number> | null;
  packVoltageV: Timed<number> | null;
  packCurrentA: Timed<number> | null;
  /** FastCharger enum without prefix, e.g. "Supercharger", "Combo". */
  fastChargerType: Timed<string> | null;
  /** CableType enum without prefix, e.g. "IEC", "SAE". */
  cableType: Timed<string> | null;
}

export interface SoftwareStatus {
  version: Timed<string> | null;
  updateAvailable: Timed<boolean> | null;
  updateVersion: Timed<string> | null;
  updateInProgress: Timed<boolean> | null;
  downloadPercent: Timed<number> | null;
  installPercent: Timed<number> | null;
  /** Raw timestamp; display through formatTeslaTimestamp (Tesla reports these in Pacific time). */
  scheduledStart: Timed<string> | null;
  expectedDurationMinutes: Timed<number> | null;
}

/**
 * View model for the Live screen. Every field is optional/nullable: a missing signal
 * must render as "—", never crash. All values are metric.
 */
export interface LiveStatus {
  vin: string;
  /** VehicleName (nickname), when streamed. */
  vehicleName: Timed<string> | null;
  /** Prefer Soc, fall back to BatteryLevel. Percent 0..100. */
  batteryPercent: Timed<number> | null;
  chargeLimitPercent: Timed<number> | null;
  rangeKm: Timed<number> | null;
  /** Raw ChargeState text, e.g. "ChargeStateIdle". */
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
  /**
   * Parsed DestinationName / DestinationLocation (null when both are absent or invalid).
   * May hold leftover values after parking; use isActiveNavigation() before showing the Navigation card.
   */
  destination: Destination | null;
  /** MinutesToArrival. */
  minutesToArrival: Timed<number> | null;
  /** MilesToArrival, in km. */
  distanceToArrivalKm: Timed<number> | null;
  /** ExpectedEnergyPercentAtTripArrival. */
  expectedArrivalPercent: Timed<number> | null;
  /** RouteTrafficMinutesDelay. */
  trafficDelayMinutes: Timed<number> | null;
  /** Flattened alert names from legacy alert:* signals (alerts normally come from /alerts). */
  alerts: string[];
  /** Max updated_at over all signals; drives "Updated 2 min ago". */
  lastUpdate: IsoUtc | null;
  security: SecurityStatus;
  tires: TireStatus;
  climate: ClimateStatus;
  battery: BatteryStatus;
  charging: ChargingStatus;
  software: SoftwareStatus;
}

const VALID_GEARS = new Set<string>(['P', 'R', 'N', 'D']);
const VALID_SENTRY = new Set<string>(['Off', 'Idle', 'Armed', 'Aware', 'Panic', 'Quiet']);
const VALID_WINDOW = new Set<string>(['Closed', 'PartiallyOpen', 'Opened']);
const VALID_HVAC_POWER = new Set<string>(['Off', 'On', 'Precondition', 'OverheatProtect']);
const VALID_KEEPER = new Set<string>(['Off', 'On', 'Dog', 'Party']);
const VALID_CABIN_OVERHEAT = new Set<string>(['Off', 'On', 'FanOnly']);
const VALID_DEFROST = new Set<string>(['Off', 'Normal', 'Max', 'AutoDefog']);
/** Firmware from which DoorState reports PassengerFront / DriverRear in the right places. */
const DOOR_SWAP_FIXED_FIRMWARE = '2024.44.32';
/** value_text kept by an ingestor that stores a Tesla `invalid` Value verbatim, e.g. '{"invalid":true}'. */
const INVALID_TEXT = /^\{\s*"?invalid"?\s*:\s*(true|false)\s*\}$/i;

const DOOR_KEYS: Record<keyof DoorStates, string> = {
  driverFront: 'DriverFront',
  driverRear: 'DriverRear',
  passengerFront: 'PassengerFront',
  passengerRear: 'PassengerRear',
  frunk: 'TrunkFront',
  trunk: 'TrunkRear',
};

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

/** Enum signal: "WindowStateClosed" with the given prefix -> "Closed", or null when unknown/invalid. */
function parseEnum(row: LatestSignal | undefined, prefix: string, allowed: Set<string>): Timed<string> | null {
  return mapTimed(parseText(row), (v) => {
    const stripped = stripPrefix(v, prefix);
    return allowed.has(stripped) ? stripped : null;
  });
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

/**
 * Parse raw DestinationName / DestinationLocation so leftover values stay inspectable;
 * use isActiveNavigation() to decide whether a route is actually active in the UI.
 */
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

/** Doors message: every key must be a boolean, otherwise the state is unknown. */
function parseDoors(row: LatestSignal | undefined, swapPassengerFrontAndDriverRear: boolean): Timed<DoorStates> | null {
  const text = parseText(row);
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text.value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const get = (k: string): boolean | null => (typeof obj[k] === 'boolean' ? (obj[k] as boolean) : null);
    const driverFront = get(DOOR_KEYS.driverFront);
    let driverRear = get(DOOR_KEYS.driverRear);
    let passengerFront = get(DOOR_KEYS.passengerFront);
    const passengerRear = get(DOOR_KEYS.passengerRear);
    const frunk = get(DOOR_KEYS.frunk);
    const trunk = get(DOOR_KEYS.trunk);
    if (
      driverFront === null ||
      driverRear === null ||
      passengerFront === null ||
      passengerRear === null ||
      frunk === null ||
      trunk === null
    ) {
      return null;
    }
    if (swapPassengerFrontAndDriverRear) {
      // Before 2024.44.32 Tesla reports these two doors in each other's place.
      [driverRear, passengerFront] = [passengerFront, driverRear];
    }
    return {
      value: { driverFront, driverRear, passengerFront, passengerRear, frunk, trunk },
      updatedAt: text.updatedAt,
    };
  } catch {
    return null;
  }
}

/** TireLocation message over MQTT: only the true corners are present, e.g. {"front_left":true}. */
function parseCornerStates(row: LatestSignal | undefined): Timed<CornerStates> | null {
  const text = parseText(row);
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text.value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const flag = (k: string) => obj[k] === true;
    return {
      value: { fl: flag('front_left'), fr: flag('front_right'), rl: flag('rear_left'), rr: flag('rear_right') },
      updatedAt: text.updatedAt,
    };
  } catch {
    return null;
  }
}

function parseSecurity(byName: Map<string, LatestSignal>, firmware: Timed<string> | null): SecurityStatus {
  const locked = parseBool(byName.get(SIGNAL.locked));
  // Assume a current car when the firmware is unknown; only a known older firmware swaps the doors.
  const swap = firmware !== null && firmwareAtLeast(firmware.value, DOOR_SWAP_FIXED_FIRMWARE) === false;
  const doors = parseDoors(byName.get(SIGNAL.doorState), swap);
  const windows = {
    fd: parseEnum(byName.get(SIGNAL.fdWindow), 'WindowState', VALID_WINDOW) as Timed<WindowState> | null,
    fp: parseEnum(byName.get(SIGNAL.fpWindow), 'WindowState', VALID_WINDOW) as Timed<WindowState> | null,
    rd: parseEnum(byName.get(SIGNAL.rdWindow), 'WindowState', VALID_WINDOW) as Timed<WindowState> | null,
    rp: parseEnum(byName.get(SIGNAL.rpWindow), 'WindowState', VALID_WINDOW) as Timed<WindowState> | null,
  };
  const sentry = parseEnum(byName.get(SIGNAL.sentryMode), 'SentryModeState', VALID_SENTRY) as Timed<SentryState> | null;
  const chargePortOpen = parseBool(byName.get(SIGNAL.chargePortDoorOpen));

  const missing: string[] = [];
  const issues: string[] = [];
  if (locked === null) missing.push('car.missing.lockState');
  else if (!locked.value) issues.push('car.issue.unlocked');
  if (doors === null) {
    missing.push('car.missing.doors');
  } else {
    const d = doors.value;
    if (d.driverFront) issues.push('car.issue.driverDoorOpen');
    if (d.passengerFront) issues.push('car.issue.passengerDoorOpen');
    if (d.driverRear) issues.push('car.issue.driverRearOpen');
    if (d.passengerRear) issues.push('car.issue.passengerRearOpen');
    if (d.frunk) issues.push('car.issue.frunkOpen');
    if (d.trunk) issues.push('car.issue.trunkOpen');
  }
  const windowMissing: Record<keyof typeof windows, string> = {
    fd: 'car.missing.windowFd',
    fp: 'car.missing.windowFp',
    rd: 'car.missing.windowRd',
    rp: 'car.missing.windowRp',
  };
  const windowOpen: Record<keyof typeof windows, string> = {
    fd: 'car.issue.windowFdOpen',
    fp: 'car.issue.windowFpOpen',
    rd: 'car.issue.windowRdOpen',
    rp: 'car.issue.windowRpOpen',
  };
  const windowPartly: Record<keyof typeof windows, string> = {
    fd: 'car.issue.windowFdPartly',
    fp: 'car.issue.windowFpPartly',
    rd: 'car.issue.windowRdPartly',
    rp: 'car.issue.windowRpPartly',
  };
  for (const key of Object.keys(windowMissing) as (keyof typeof windowMissing)[]) {
    const w = windows[key];
    if (w === null) {
      missing.push(windowMissing[key]);
    } else if (w.value !== 'Closed') {
      issues.push(w.value === 'Opened' ? windowOpen[key] : windowPartly[key]);
    }
  }
  const secure = missing.length > 0 ? null : issues.length === 0;
  return { secure, locked, doors, windows, chargePortOpen, sentry, issues, missing };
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

  const vehicleName = parseText(byName.get(SIGNAL.vehicleName));
  const batteryPercent = parseNum(byName.get(SIGNAL.soc)) ?? parseNum(byName.get(SIGNAL.batteryLevel));
  const chargeLimitPercent = parseNum(byName.get(SIGNAL.chargeLimitSoc));
  const rangeKm = mapTimed(parseNum(byName.get(SIGNAL.estBatteryRange)), milesToKm);
  const ratedRangeKm = mapTimed(parseNum(byName.get(SIGNAL.ratedRange)), milesToKm);

  const chargeState = mapTimed(parseText(byName.get(SIGNAL.chargeState)), (v) => stripPrefix(v, 'ChargeState'));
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

  const minutesToFull =
    mapTimed(parseNum(byName.get(SIGNAL.timeToFullCharge)), hoursToMinutes) ??
    mapTimed(parseNum(byName.get(SIGNAL.hoursToChargeTermination)), hoursToMinutes);
  const locked = parseBool(byName.get(SIGNAL.locked));

  const sentry = parseEnum(byName.get(SIGNAL.sentryMode), 'SentryModeState', VALID_SENTRY) as Timed<SentryState> | null;

  const insideTempC = parseNum(byName.get(SIGNAL.insideTemp));
  const outsideTempC = parseNum(byName.get(SIGNAL.outsideTemp));

  const gear = parseEnum(byName.get(SIGNAL.gear), 'ShiftState', VALID_GEARS) as Timed<Gear> | null;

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

  const security = parseSecurity(byName, firmware);
  const tires: TireStatus = {
    pressures: {
      fl: parseNum(byName.get(SIGNAL.tpmsPressureFl)),
      fr: parseNum(byName.get(SIGNAL.tpmsPressureFr)),
      rl: parseNum(byName.get(SIGNAL.tpmsPressureRl)),
      rr: parseNum(byName.get(SIGNAL.tpmsPressureRr)),
    },
    softWarnings: parseCornerStates(byName.get(SIGNAL.tpmsSoftWarnings)),
    hardWarnings: parseCornerStates(byName.get(SIGNAL.tpmsHardWarnings)),
  };
  const climate: ClimateStatus = {
    insideTempC,
    outsideTempC,
    hvacPower: parseEnum(byName.get(SIGNAL.hvacPower), 'HvacPowerState', VALID_HVAC_POWER) as Timed<HvacPower> | null,
    acEnabled: parseBool(byName.get(SIGNAL.hvacAcEnabled)),
    keeper: parseEnum(
      byName.get(SIGNAL.climateKeeperMode),
      'ClimateKeeperModeState',
      VALID_KEEPER,
    ) as Timed<ClimateKeeperMode> | null,
    cabinOverheatProtection: parseEnum(
      byName.get(SIGNAL.cabinOverheatProtection),
      'CabinOverheatProtectionModeState',
      VALID_CABIN_OVERHEAT,
    ) as Timed<CabinOverheatProtection> | null,
    defrost: parseEnum(byName.get(SIGNAL.defrostMode), 'DefrostModeState', VALID_DEFROST) as Timed<DefrostMode> | null,
  };
  const battery: BatteryStatus = {
    percent: batteryPercent,
    chargeLimitPercent,
    rangeKm,
    ratedRangeKm,
    energyRemainingKwh: parseNum(byName.get(SIGNAL.energyRemaining)),
    nominalFullPackKwh: parseNum(byName.get(SIGNAL.nominalFullPackEnergyKwh)),
    heaterOn: parseBool(byName.get(SIGNAL.batteryHeaterOn)),
    moduleTempMinC: parseNum(byName.get(SIGNAL.moduleTempMin)),
    moduleTempMaxC: parseNum(byName.get(SIGNAL.moduleTempMax)),
  };
  const charging: ChargingStatus = {
    powerKw: chargePowerKw,
    kind: chargeKind,
    minutesToFull,
    chargerVoltageV: parseNum(byName.get(SIGNAL.chargerVoltage)),
    chargeAmps: parseNum(byName.get(SIGNAL.chargeAmps)),
    phases: parseNum(byName.get(SIGNAL.chargerPhases)),
    packVoltageV: parseNum(byName.get(SIGNAL.packVoltage)),
    packCurrentA: parseNum(byName.get(SIGNAL.packCurrent)),
    fastChargerType: mapTimed(parseText(byName.get(SIGNAL.fastChargerType)), (v) => stripPrefix(v, 'FastCharger')),
    cableType: mapTimed(parseText(byName.get(SIGNAL.cableType)), (v) => stripPrefix(v, 'CableType')),
  };
  const software: SoftwareStatus = {
    version: firmware,
    updateAvailable: parseBool(byName.get(SIGNAL.softwareUpdateAvailable)),
    updateVersion: parseText(byName.get(SIGNAL.softwareUpdateVersion)),
    updateInProgress: parseBool(byName.get(SIGNAL.softwareUpdateInProgress)),
    downloadPercent: parseNum(byName.get(SIGNAL.softwareUpdateDownloadPercent)),
    installPercent: parseNum(byName.get(SIGNAL.softwareUpdateInstallPercent)),
    scheduledStart: parseText(byName.get(SIGNAL.softwareUpdateScheduledStart)),
    expectedDurationMinutes: parseNum(byName.get(SIGNAL.softwareUpdateExpectedDurationMinutes)),
  };

  return {
    vin,
    vehicleName,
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
    security,
    tires,
    climate,
    battery,
    charging,
    software,
  };
}

/**
 * True only when telemetry confirms an active, in-progress navigation route.
 *
 * Tesla Fleet Telemetry does not reliably clear leftover DestinationLocation or
 * ExpectedEnergyPercentAtTripArrival when no route is active (for example after
 * parking). Callers should also hide the Navigation card when live data is stale.
 */
export function isActiveNavigation(status: LiveStatus): boolean {
  if (!status.destination) return false;
  const gear = status.gear?.value;
  if (gear !== 'D' && gear !== 'R' && gear !== 'N') return false;
  const hasPositiveEta =
    status.minutesToArrival !== null &&
    Number.isFinite(status.minutesToArrival.value) &&
    status.minutesToArrival.value > 0;
  const hasPositiveDistance =
    status.distanceToArrivalKm !== null &&
    Number.isFinite(status.distanceToArrivalKm.value) &&
    status.distanceToArrivalKm.value > 0;
  return hasPositiveEta || hasPositiveDistance;
}

/**
 * Human-readable destination label for the Navigation card.
 * Uses DestinationName when present and non-empty; otherwise falls back to a
 * generic label and never exposes raw coordinates.
 */
export function destinationLabel(destination: Destination | null | undefined, fallback = t('car.destination')): string {
  const name = destination?.name?.trim();
  return name ? name : fallback;
}
