/**
 * Named places model, coordinate matching, and frequent-place suggestions.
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
  dismissedSuggestions: string[];
}

export interface DismissSuggestionRequest {
  key: string;
}

export const PLACE_NAME_MIN = 1;
export const PLACE_NAME_MAX = 40;
export const PLACE_RADIUS_MIN_M = 10;
export const PLACE_RADIUS_MAX_M = 10_000;
export const DEFAULT_PLACE_RADIUS_M = 150;
export const MAX_PLACES = 50;

export const SUGGESTION_EPS_M = 150;
export const SUGGESTION_MIN_VISITS = 3;
export const SUGGESTION_MIN_SOURCES = 2;
export const SUGGESTION_MAX_COUNT = 5;
export const SUGGESTION_KEY_PATTERN = /^c_[0-9a-f]{16}$/;

export const PLACES_ROUTES = {
  list: '/api/places', // GET
  create: '/api/places', // POST
  itemPattern: '/api/places/:id', // PATCH, DELETE
  item: (id: number) => `/api/places/${id}`,
  dismissSuggestion: '/api/places/dismissed-suggestions', // POST { key }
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

/**
 * Deterministic, opaque cluster key from quantized coordinates (~200 m grid).
 * Uses two independent 32-bit FNV-1a hashes so raw coordinates never leave the client
 * or enter dismissal storage/logs.
 */
export function suggestionClusterKey(lat: number, lon: number): string {
  const latCell = Math.round(lat * 500);
  const lonCell = Math.round(lon * 500);
  const raw = `${latCell}:${lonCell}`;

  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + i * 31;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `c_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export interface PlaceSuggestion {
  key: string;
  lat: number;
  lon: number;
  visitCount: number;
  sourceCount: number;
}

export interface PlaceSuggestionInput {
  trips?: readonly Pick<Trip, 'id' | 'start_lat' | 'start_lon' | 'end_lat' | 'end_lon'>[];
  parking?: readonly Pick<ParkingSession, 'id' | 'lat' | 'lon'>[];
  charges?: readonly Pick<Charge, 'id' | 'lat' | 'lon'>[];
  places: readonly Place[];
  dismissedKeys?: readonly string[] | ReadonlySet<string>;
  epsM?: number;
  minVisits?: number;
  minSources?: number;
  maxSuggestions?: number;
}

interface RawEndpoint {
  lat: number;
  lon: number;
  sourceKey: string;
}

interface ClusterAcc {
  latSum: number;
  lonSum: number;
  count: number;
  sources: Set<string>;
}

/**
 * Pure clustering over already loaded trips, parking sessions, and charges.
 * Proposes frequent unnamed spots (>= 3 visits across >= 2 distinct trips/sessions)
 * that are outside existing places and not dismissed. Never auto-creates places.
 */
export function computePlaceSuggestions(input: PlaceSuggestionInput): PlaceSuggestion[] {
  const epsM = input.epsM ?? SUGGESTION_EPS_M;
  const minVisits = input.minVisits ?? SUGGESTION_MIN_VISITS;
  const minSources = input.minSources ?? SUGGESTION_MIN_SOURCES;
  const maxSuggestions = input.maxSuggestions ?? SUGGESTION_MAX_COUNT;
  const dismissed =
    input.dismissedKeys instanceof Set ? input.dismissedKeys : new Set<string>(input.dismissedKeys ?? []);

  const points: RawEndpoint[] = [];
  const pushPoint = (lat: number | null | undefined, lon: number | null | undefined, sourceKey: string) => {
    if (!isValidCoords(lat, lon) || typeof lon !== 'number') return;
    // Ignore sentinel (0, 0) coordinates from missing GPS locks.
    if (lat === 0 && lon === 0) return;
    if (matchPlace(lat, lon, input.places) !== null) return;
    points.push({ lat, lon, sourceKey });
  };

  for (const trip of input.trips ?? []) {
    pushPoint(trip.start_lat, trip.start_lon, `trip:${trip.id}`);
    pushPoint(trip.end_lat, trip.end_lon, `trip:${trip.id}`);
  }
  for (const session of input.parking ?? []) {
    pushPoint(session.lat, session.lon, `parking:${session.id}`);
  }
  for (const charge of input.charges ?? []) {
    pushPoint(charge.lat, charge.lon, `charge:${charge.id}`);
  }

  if (points.length < minVisits) return [];

  // Deterministic ordering so clustering never depends on input array ordering.
  points.sort((a, b) => {
    if (a.lat !== b.lat) return a.lat - b.lat;
    if (a.lon !== b.lon) return a.lon - b.lon;
    return a.sourceKey < b.sourceKey ? -1 : a.sourceKey > b.sourceKey ? 1 : 0;
  });

  const clusters: ClusterAcc[] = [];
  for (const pt of points) {
    let joined: ClusterAcc | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const cluster of clusters) {
      const cLat = cluster.latSum / cluster.count;
      const cLon = cluster.lonSum / cluster.count;
      const d = haversineM(pt.lat, pt.lon, cLat, cLon);
      if (d <= epsM && d < bestDist) {
        joined = cluster;
        bestDist = d;
      }
    }
    if (joined) {
      joined.latSum += pt.lat;
      joined.lonSum += pt.lon;
      joined.count += 1;
      joined.sources.add(pt.sourceKey);
    } else {
      clusters.push({
        latSum: pt.lat,
        lonSum: pt.lon,
        count: 1,
        sources: new Set([pt.sourceKey]),
      });
    }
  }

  const results: PlaceSuggestion[] = [];
  const seenKeys = new Set<string>();
  for (const cluster of clusters) {
    if (cluster.count < minVisits || cluster.sources.size < minSources) continue;
    const lat = cluster.latSum / cluster.count;
    const lon = cluster.lonSum / cluster.count;
    if (matchPlace(lat, lon, input.places) !== null) continue;
    const key = suggestionClusterKey(lat, lon);
    if (dismissed.has(key) || seenKeys.has(key)) continue;
    seenKeys.add(key);
    results.push({
      key,
      lat,
      lon,
      visitCount: cluster.count,
      sourceCount: cluster.sources.size,
    });
  }

  results.sort((a, b) => {
    if (b.visitCount !== a.visitCount) return b.visitCount - a.visitCount;
    if (b.sourceCount !== a.sourceCount) return b.sourceCount - a.sourceCount;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  return results.slice(0, maxSuggestions);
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
