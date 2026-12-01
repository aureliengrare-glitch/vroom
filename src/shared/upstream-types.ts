/**
 * Response shapes of the read-only telemetry ingestor API (UPSTREAM_URL, default http://127.0.0.1:8787).
 * The dashboard server proxies these under /api/*, enriching trips, charges, parking, and sentry with
 * offline server-side locality labels (`start_locality`, `end_locality`, `locality`).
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
  /** Assisted-driving distance & share (ingestor 0.4.0+, HW4 / firmware 2025.44.25.5+). */
  assisted_km?: number | null;
  assisted_pct?: number | null;
  /** 1 when MilesSinceReset/SelfDrivingMilesSinceReset decreased during the trip, 0 otherwise. */
  assisted_reset_detected?: number | null;
  /** Offline city/village label enriched by the dashboard server (nearest within 15 km, else null). */
  start_locality?: string | null;
  /** Offline city/village label enriched by the dashboard server (nearest within 15 km, else null). */
  end_locality?: string | null;
}

export interface TripsResponse {
  vin: string;
  trips: Trip[];
}

/** Ordered [lon, lat, unix_seconds] samples for one trip (no VIN). */
export interface TripRoute {
  trip_id: number;
  points: [number, number, number][];
}

/** Local monthly Tesla Fleet API usage counters for the current UTC calendar month (no VIN). */
export interface TeslaUsage {
  month: string;
  streaming_signals: number;
  commands: number;
  data_requests: number;
  wakes: number;
  as_of: IsoUtc;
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
  /** Offline city/village label enriched by the dashboard server (nearest within 15 km, else null). */
  locality?: string | null;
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

export type ParkingCause = 'sentry' | 'climate' | 'overheat_protection' | 'standby';

export interface ParkingSession {
  id: number;
  started_at: IsoUtc;
  ended_at: IsoUtc | null;
  lat: number | null;
  lon: number | null;
  place_name: string | null;
  start_soc: number | null;
  end_soc: number | null;
  start_energy_kwh: number | null;
  end_energy_kwh: number | null;
  energy_lost_kwh: number | null;
  start_rated_range_km: number | null;
  end_rated_range_km: number | null;
  range_lost_km: number | null;
  duration_s: number | null;
  drain_pct_per_day: number | null;
  sentry_minutes: number;
  hvac_minutes: number;
  overheat_protect_active: boolean;
  low_confidence: boolean;
  likely_cause: ParkingCause | null;
  status: RecordStatus;
  sentry_events_count: number;
  /** Offline city/village label enriched by the dashboard server (nearest within 15 km, else null). */
  locality?: string | null;
}

export interface ParkingResponse {
  vin: string;
  /** Newest first. */
  sessions: ParkingSession[];
}

export type SentryEventKind = 'aware' | 'panic';

export interface SentryEvent {
  id: number;
  ts: IsoUtc;
  kind: SentryEventKind;
  prev_state: string | null;
  state: string;
  lat: number | null;
  lon: number | null;
  parking_session_id: number | null;
  /** Offline city/village label enriched by the dashboard server (nearest within 15 km, else null). */
  locality?: string | null;
}

export interface SentryResponse {
  vin: string;
  /** Newest first. */
  events: SentryEvent[];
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
  'parking',
  'sentry',
  'usage',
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
  parking: ParkingResponse;
  sentry: SentryResponse;
  usage: TeslaUsage;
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
