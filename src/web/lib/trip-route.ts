/**
 * Pure helpers for trip mini-map routes: coordinate validation, deduplication,
 * point-count clamping, GeoJSON construction (real route vs straight-line fallback),
 * and bounding-box calculation.
 *
 * All coordinates use MapLibre [lon, lat] order.
 */

export type LngLat = [number, number];
export type RouteBounds = [LngLat, LngLat];

export const MAX_ROUTE_POINTS = 2000;

export function isValidLngLat(lon: unknown, lat: unknown): boolean {
  if (typeof lon !== 'number' || typeof lat !== 'number') return false;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return false;
  if (lon === 0 && lat === 0) return false;
  return true;
}

/** Evenly downsample coordinates to at most `maxPoints`, always keeping the first and last point. */
export function clampRouteCoords(coords: readonly LngLat[], maxPoints = MAX_ROUTE_POINTS): LngLat[] {
  const n = coords.length;
  if (maxPoints < 2 || n <= maxPoints) return coords.map(([lon, lat]) => [lon, lat]);
  const lastIdx = n - 1;
  const denom = maxPoints - 1;
  const out: LngLat[] = [];
  let prevIdx = -1;
  for (let i = 0; i < maxPoints; i++) {
    let idx: number;
    if (i === 0) {
      idx = 0;
    } else if (i === denom) {
      idx = lastIdx;
    } else {
      idx = Math.floor((i * lastIdx) / denom + 0.5);
      if (idx <= prevIdx) idx = prevIdx + 1;
      if (idx >= lastIdx) idx = lastIdx - 1;
    }
    const pt = coords[idx];
    if (pt) out.push([pt[0], pt[1]]);
    prevIdx = idx;
  }
  const first = coords[0];
  const last = coords[lastIdx];
  if (first && out.length > 0) out[0] = [first[0], first[1]];
  if (last && out.length > 1) out[out.length - 1] = [last[0], last[1]];
  return out;
}

/**
 * Parse raw route points from `/api/trips/:id/route` (`[[lon, lat, unix_s], ...]`).
 * Drops invalid entries, NaN/Infinity, out-of-range coords, (0, 0), and consecutive duplicates,
 * then caps at `maxPoints` keeping endpoints.
 */
export function parseRoutePoints(raw: unknown, maxPoints = MAX_ROUTE_POINTS): LngLat[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: LngLat[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const lon = item[0];
    const lat = item[1];
    if (!isValidLngLat(lon, lat)) continue;
    const prev = cleaned[cleaned.length - 1];
    if (prev && prev[0] === lon && prev[1] === lat) continue;
    cleaned.push([lon as number, lat as number]);
  }
  return clampRouteCoords(cleaned, maxPoints);
}

export interface RouteLineFeature {
  type: 'Feature';
  properties: Record<string, never>;
  geometry: {
    type: 'LineString';
    coordinates: LngLat[];
  };
}

export type TripRouteRenderMode = 'route' | 'fallback' | 'none';

export interface TripRouteGeometry {
  mode: TripRouteRenderMode;
  coordinates: LngLat[];
  feature: RouteLineFeature | null;
  bounds: RouteBounds | null;
}

export interface BuildTripRouteInput {
  start: LngLat | null;
  end: LngLat | null;
  dest?: LngLat | null;
  /** Validated [lon, lat] route coordinates, or null if not available / failed. */
  routeCoords?: readonly LngLat[] | null;
  /** Open trips always use the straight-line fallback. */
  isOpen?: boolean;
}

/** Compute [[minLon, minLat], [maxLon, maxLat]] covering all given valid coordinates. */
export function computeRouteBounds(points: readonly (LngLat | null | undefined)[]): RouteBounds | null {
  let minLon = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  let count = 0;

  for (const pt of points) {
    if (!pt || !isValidLngLat(pt[0], pt[1])) continue;
    const [lon, lat] = pt;
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
    count++;
  }

  if (count === 0) return null;
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ];
}

/**
 * Decide whether to draw the real driven route or the dashed start->end fallback,
 * build the GeoJSON LineString feature, and compute camera bounds covering every point.
 */
export function buildTripRouteGeometry(input: BuildTripRouteInput): TripRouteGeometry {
  const start = input.start && isValidLngLat(input.start[0], input.start[1]) ? input.start : null;
  const end = input.end && isValidLngLat(input.end[0], input.end[1]) ? input.end : null;
  const dest = input.dest && isValidLngLat(input.dest[0], input.dest[1]) ? input.dest : null;
  const route = !input.isOpen && input.routeCoords ? parseRoutePoints(input.routeCoords) : [];

  let mode: TripRouteRenderMode = 'none';
  let coordinates: LngLat[] = [];

  if (route.length >= 2) {
    mode = 'route';
    coordinates = route;
  } else if (start && end) {
    mode = 'fallback';
    coordinates = [start, end];
  }

  const feature: RouteLineFeature | null =
    coordinates.length >= 2
      ? {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates },
        }
      : null;

  const bounds = computeRouteBounds([start, end, dest, ...coordinates]);
  return { mode, coordinates, feature, bounds };
}
