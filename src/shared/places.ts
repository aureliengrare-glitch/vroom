/**
 * Named places model and coordinate matching.
 * Pure isomorphic module (no DOM or Node imports), shared by the server and PWA.
 */

import type { Charge, ParkingSession, SentryEvent, Trip } from './upstream-types.ts';

export const PLACE_ICONS = ['home', 'work', 'school', 'shop', 'charger', 'star', 'pin'] as const;
export type PlaceIcon = (typeof PLACE_ICONS)[number];

export type PlaceKind = 'home' | 'user';

export interface Place {
  id: number;
  kind: PlaceKind;
  /** NULL is allowed only for kind='home'; UI renders the localized word for Home when null. */
  name: string | null;
  icon: PlaceIcon;
  lat: number;
  lon: number;
  radiusM: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreatePlaceRequest {
  name: string;
  icon: PlaceIcon;
  lat: number;
  lon: number;
  radiusM: number;
}

export interface UpdatePlaceRequest {
  name?: string | null;
  icon?: PlaceIcon;
  lat?: number;
  lon?: number;
  radiusM?: number;
}

export interface DeletePlaceRequest {
  confirm?: boolean;
}

export interface PlacesListResponse {
  places: Place[];
}

export const PLACE_NAME_MIN = 1;
export const PLACE_NAME_MAX = 40;
export const PLACE_RADIUS_MIN_M = 10;
export const PLACE_RADIUS_MAX_M = 10_000;
export const DEFAULT_PLACE_RADIUS_M = 150;
export const MAX_PLACES = 50;

export const PLACES_ROUTES = {
  list: '/api/places', // GET
  create: '/api/places', // POST
  itemPattern: '/api/places/:id', // PATCH, DELETE
  item: (id: number) => `/api/places/${id}`,
} as const;

const PLACE_ICON_SET = new Set<string>(PLACE_ICONS);

export function isPlaceIcon(value: unknown): value is PlaceIcon {
  return typeof value === 'string' && PLACE_ICON_SET.has(value);
}

const EARTH_RADIUS_M = 6_371_000;

/** Great-circle distance in metres (haversine). */
export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** True when both values are finite WGS84 coordinates. */
export function isValidCoords(lat: unknown, lon: unknown): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

/** Localized display name for a place: custom name when set, else localized Home fallback. */
export function placeDisplayName(place: Pick<Place, 'kind' | 'name'>, homeFallback: string): string {
  const trimmed = place.name?.trim();
  if (trimmed) return trimmed;
  return homeFallback;
}

/**
 * Find the best matching place whose radius contains (lat, lon).
 * Overlap tie-breaker (deterministic):
 *   1. closest centre
 *   2. smaller radius
 *   3. Home place
 *   4. lowest id
 * Returns null for missing or invalid coordinates.
 */
export function matchPlace(
  lat: number | null | undefined,
  lon: number | null | undefined,
  places: readonly Place[],
): Place | null {
  if (!isValidCoords(lat, lon) || typeof lon !== 'number') return null;

  let best: Place | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const place of places) {
    if (!isValidCoords(place.lat, place.lon)) continue;
    const dist = haversineM(lat, lon, place.lat, place.lon);
    if (dist > place.radiusM) continue;

    if (best === null) {
      best = place;
      bestDist = dist;
      continue;
    }

    if (dist < bestDist) {
      best = place;
      bestDist = dist;
      continue;
    }
    if (dist > bestDist) continue;

    if (place.radiusM < best.radiusM) {
      best = place;
      bestDist = dist;
      continue;
    }
    if (place.radiusM > best.radiusM) continue;

    const placeHomeRank = place.kind === 'home' ? 0 : 1;
    const bestHomeRank = best.kind === 'home' ? 0 : 1;
    if (placeHomeRank < bestHomeRank) {
      best = place;
      bestDist = dist;
      continue;
    }
    if (placeHomeRank > bestHomeRank) continue;

    if (place.id < best.id) {
      best = place;
      bestDist = dist;
    }
  }

  return best;
}

export function findHomePlace(places: readonly Place[]): Place | null {
  return places.find((p) => p.kind === 'home') ?? null;
}

export function matchTripPlaces(
  trip: Pick<Trip, 'start_lat' | 'start_lon' | 'end_lat' | 'end_lon'>,
  places: readonly Place[],
): { start: Place | null; end: Place | null } {
  return {
    start: matchPlace(trip.start_lat, trip.start_lon, places),
    end: matchPlace(trip.end_lat, trip.end_lon, places),
  };
}

export function matchChargePlace(charge: Pick<Charge, 'lat' | 'lon'>, places: readonly Place[]): Place | null {
  return matchPlace(charge.lat, charge.lon, places);
}

export function matchParkingPlace(
  session: Pick<ParkingSession, 'lat' | 'lon'>,
  places: readonly Place[],
): Place | null {
  return matchPlace(session.lat, session.lon, places);
}

export function matchSentryPlace(event: Pick<SentryEvent, 'lat' | 'lon'>, places: readonly Place[]): Place | null {
  return matchPlace(event.lat, event.lon, places);
}

/** Build a GeoJSON Polygon approximating a circle of `radiusM` metres around (lat, lon). */
export function placeCircleGeoJson(lat: number, lon: number, radiusM: number, steps = 48) {
  const coords: [number, number][] = [];
  const latRad = (lat * Math.PI) / 180;
  const dLat = radiusM / EARTH_RADIUS_M;
  const cosLat = Math.max(1e-6, Math.cos(latRad));
  const dLon = dLat / cosLat;

  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * 2 * Math.PI;
    const pLat = lat + (dLat * Math.sin(theta) * 180) / Math.PI;
    const pLon = lon + (dLon * Math.cos(theta) * 180) / Math.PI;
    coords.push([pLon, pLat]);
  }

  return {
    type: 'Feature' as const,
    properties: {},
    geometry: {
      type: 'Polygon' as const,
      coordinates: [coords],
    },
  };
}
