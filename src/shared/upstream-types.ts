/**
 * Response shapes of the read-only telemetry ingestor API (UPSTREAM_URL, default http://127.0.0.1:8787).
 * The dashboard server proxies these bodies unchanged under /api/*, so the browser sees the same types.
 *
 * Conventions:
 * - Timestamps are UTC ISO-8601 strings.
 * - Any field may be null when the ingestor has no value; treat absence and null the same.
 * - /trips and /charges are already metric (km, km/h). /latest is raw Tesla units (see shared/units.ts).
 */

export type IsoUtc = string;

export interface HealthResponse {
  ok: boolean;
  events: number;
  trips: number;
  charges: number;
  latest_event_ts: IsoUtc | null;
  expected_vin: string | null;
}

export interface LatestSignal {
  signal_name: string;
  value_text: string | null;
  value_num: number | null;
  updated_at: IsoUtc;
}

export interface LatestResponse {
  vin: string;
  latest: LatestSignal[];
}

export type RecordStatus = 'open' | 'closed';

export interface Trip {
  id: number;
  started_at: IsoUtc;
  ended_at: IsoUtc | null;
  start_lat: number | null;
  start_lon: number | null;
  end_lat: number | null;
  end_lon: number | null;
  start_odometer_km: number | null;
  end_odometer_km: number | null;
  distance_km: number | null;
  start_soc: number | null;
  end_soc: number | null;
  max_speed_kmh: number | null;
  /** Last valid navigation destination seen during the trip; null when none was set. */
  dest_name: string | null;
  dest_lat: number | null;
  dest_lon: number | null;
  status: RecordStatus;
  /** Derived at trip close (ingestor 0.3.0+; absent from an older ingestor). */
  avg_speed_kmh?: number | null;
  /** EnergyRemaining delta, else SOC delta x NominalFullPackEnergyKwh (kWh). */
  energy_used_kwh?: number | null;
  wh_per_km?: number | null;
  avg_outside_temp_c?: number | null;
}

export interface TripsResponse {
  vin: string;
  trips: Trip[];
}

export type ChargerClass = 'supercharger' | 'dc' | 'ac';

export interface Charge {
  id: number;
  started_at: IsoUtc;
  ended_at: IsoUtc | null;
  start_soc: number | null;
  end_soc: number | null;
  energy_added_kwh: number | null;
  max_power_kw: number | null;
  /** Free text from the ingestor, typically "AC" or "DC". */
  charger_type: string | null;
  lat: number | null;
  lon: number | null;
  status: RecordStatus;
  /** Derived at session close (ingestor 0.3.0+; absent from an older ingestor). */
  avg_power_kw?: number | null;
  /** Telemetry-only class; "ac" is split into home / other by the dashboard (home setting). */
  charger_class?: ChargerClass | null;
  /** FastCharger enum name without prefix: Supercharger, CHAdeMO, Combo (CCS), GB, Other… */
  fast_charger_type?: string | null;
  /** CableType enum name without prefix: IEC, SAE, GB_AC, GB_DC, SNA. */
  cable_type?: string | null;
  peak_voltage_v?: number | null;
  pack_voltage_v?: number | null;
  pack_current_a?: number | null;
  charge_amps?: number | null;
  phases?: number | null;
}

export interface ChargesResponse {
  vin: string;
  charges: Charge[];
}

/** One vehicle alert (Fleet Telemetry `alerts` record). Active while ended_at is null. */
export interface VehicleAlert {
  id: number;
  /** Raw Tesla alert name, e.g. "TirePressureLow". */
  name: string;
  /** Audiences (Customer, Service, ServiceFix) as streamed; null when unknown. */
  audiences: string[] | null;
  started_at: IsoUtc;
  ended_at: IsoUtc | null;
  status: 'active' | 'ended';
}

export interface AlertsResponse {
  vin: string;
  /** Newest first by started_at. */
  alerts: VehicleAlert[];
}

/** Battery health sample: the highest-SOC (>= 50 %) sample of a UTC day. */
export interface BatteryDay {
  ts: IsoUtc;
  soc: number | null;
  /** EstBatteryRange in km. */
  range_km: number | null;
  /** RatedRange in km. */
  rated_range_km: number | null;
  /** rated (else estimated) range / SOC x 100, km. */
  range_at_100_km: number | null;
  energy_remaining_kwh: number | null;
  nominal_full_pack_kwh: number | null;
  module_temp_min_c: number | null;
  module_temp_max_c: number | null;
  /** 0 / 1 from the ingestor. */
  battery_heater_on: number | null;
}

export interface BatteryResponse {
  vin: string;
  /** Newest first. */
  days: BatteryDay[];
}

export interface TelemetryEvent {
  ts: IsoUtc;
  signal_name: string;
  value_text: string | null;
  value_num: number | null;
}

/** Newest first. */
export interface EventsResponse {
  vin: string;
  events: TelemetryEvent[];
}

export interface StatsResponse {
  events: number;
  open_trips: number;
  open_charges: number;
}

/** Proxied endpoint names, i.e. /api/<name> -> UPSTREAM_URL/<name>. */
export const UPSTREAM_ENDPOINTS = [
  'latest',
  'trips',
  'charges',
  'events',
  'stats',
  'health',
  'alerts',
  'battery',
] as const;
export type UpstreamEndpoint = (typeof UPSTREAM_ENDPOINTS)[number];

export interface UpstreamResponseMap {
  latest: LatestResponse;
  trips: TripsResponse;
  charges: ChargesResponse;
  events: EventsResponse;
  stats: StatsResponse;
  health: HealthResponse;
  alerts: AlertsResponse;
  battery: BatteryResponse;
}

/** Query parameters accepted by the upstream (and forwarded by the proxy after validation). */
export interface UpstreamQuery {
  vin?: string;
  /** 1..1000 */
  limit?: number;
  /** Only meaningful for /events. */
  signal?: string;
}

export const UPSTREAM_MAX_LIMIT = 1000;
