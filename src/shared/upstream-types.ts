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
}

export interface TripsResponse {
  vin: string;
  trips: Trip[];
}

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
}

export interface ChargesResponse {
  vin: string;
  charges: Charge[];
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
export const UPSTREAM_ENDPOINTS = ['latest', 'trips', 'charges', 'events', 'stats', 'health'] as const;
export type UpstreamEndpoint = (typeof UPSTREAM_ENDPOINTS)[number];

export interface UpstreamResponseMap {
  latest: LatestResponse;
  trips: TripsResponse;
  charges: ChargesResponse;
  events: EventsResponse;
  stats: StatsResponse;
  health: HealthResponse;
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
