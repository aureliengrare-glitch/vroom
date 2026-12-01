import { describe, expect, it } from 'vitest';
import {
  buildTripRouteGeometry,
  clampRouteCoords,
  computeRouteBounds,
  isValidLngLat,
  parseRoutePoints,
} from '../../src/web/lib/trip-route.ts';

describe('isValidLngLat', () => {
  it('accepts valid Earth coordinates and rejects invalid, NaN, out-of-range, and 0,0', () => {
    expect(isValidLngLat(-3.71, 40.415)).toBe(true);
    expect(isValidLngLat(180, -90)).toBe(true);
    expect(isValidLngLat(0, 40.415)).toBe(true);
    expect(isValidLngLat(-3.71, 0)).toBe(true);

    expect(isValidLngLat(0, 0)).toBe(false);
    expect(isValidLngLat(Number.NaN, 40)).toBe(false);
    expect(isValidLngLat(-3.7, Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidLngLat(180.1, 40)).toBe(false);
    expect(isValidLngLat(-180.1, 40)).toBe(false);
    expect(isValidLngLat(-3.7, 90.1)).toBe(false);
    expect(isValidLngLat(-3.7, -90.1)).toBe(false);
    expect(isValidLngLat('40', 40)).toBe(false);
    expect(isValidLngLat(null, undefined)).toBe(false);
  });
});

describe('parseRoutePoints', () => {
  it('filters invalid entries, drops consecutive duplicates, and preserves order', () => {
    const raw = [
      [-3.71, 40.415, 1000],
      [-3.71, 40.415, 1010], // consecutive dup
      [0, 0, 1015], // Null Island
      [Number.NaN, 40.42, 1020],
      [200, 40.42, 1025], // lon out of range
      [-3.7, 95, 1030], // lat out of range
      'bad',
      null,
      [-3.7], // too short
      [-3.7, 40.42, 1040],
      [-3.69, 40.43, 1050],
    ];
    expect(parseRoutePoints(raw)).toEqual([
      [-3.71, 40.415],
      [-3.7, 40.42],
      [-3.69, 40.43],
    ]);
  });

  it('returns empty array on non-array input', () => {
    expect(parseRoutePoints(null)).toEqual([]);
    expect(parseRoutePoints(undefined)).toEqual([]);
    expect(parseRoutePoints({})).toEqual([]);
  });

  it('downsamples cleanly when over the cap while keeping exact first and last points', () => {
    const many = Array.from({ length: 2500 }, (_, i) => [-3.7 + i * 0.0001, 40.4 + i * 0.0001] as [number, number]);
    const clamped = clampRouteCoords(many, 2000);
    expect(clamped).toHaveLength(2000);
    expect(clamped[0]).toEqual(many[0]);
    expect(clamped[1999]).toEqual(many[2499]);
  });
});

describe('buildTripRouteGeometry', () => {
  const start: [number, number] = [-3.71, 40.415];
  const end: [number, number] = [-3.677, 40.4388];

  it('builds a real route polyline and fits bounds to all route points and markers', () => {
    const routeCoords: [number, number][] = [
      [-3.71, 40.415],
      [-3.725, 40.428], // detours west past start/end
      [-3.69, 40.445], // detours north past start/end
      [-3.677, 40.4388],
    ];
    const geo = buildTripRouteGeometry({ start, end, routeCoords, isOpen: false });
    expect(geo.mode).toBe('route');
    expect(geo.coordinates).toEqual(routeCoords);
    expect(geo.feature?.geometry.type).toBe('LineString');
    expect(geo.feature?.geometry.coordinates).toEqual(routeCoords);
    expect(geo.bounds).toEqual([
      [-3.725, 40.415],
      [-3.677, 40.445],
    ]);
  });

  it('falls back to a straight start->end line when route has fewer than 2 points', () => {
    const geo0 = buildTripRouteGeometry({ start, end, routeCoords: [], isOpen: false });
    expect(geo0.mode).toBe('fallback');
    expect(geo0.coordinates).toEqual([start, end]);

    const geo1 = buildTripRouteGeometry({ start, end, routeCoords: [start], isOpen: false });
    expect(geo1.mode).toBe('fallback');
    expect(geo1.coordinates).toEqual([start, end]);

    const geoNull = buildTripRouteGeometry({ start, end, routeCoords: null, isOpen: false });
    expect(geoNull.mode).toBe('fallback');
    expect(geoNull.coordinates).toEqual([start, end]);
  });

  it('uses straight-line fallback when the trip is still open', () => {
    const geo = buildTripRouteGeometry({
      start,
      end,
      routeCoords: [start, [-3.69, 40.43], end],
      isOpen: true,
    });
    expect(geo.mode).toBe('fallback');
    expect(geo.coordinates).toEqual([start, end]);
  });

  it('returns mode=none when end coordinates are absent', () => {
    const geo = buildTripRouteGeometry({ start, end: null, routeCoords: [], isOpen: false });
    expect(geo.mode).toBe('none');
    expect(geo.feature).toBeNull();
    expect(geo.bounds).toEqual([start, start]);
  });

  it('returns null bounds when no valid coordinates exist', () => {
    expect(computeRouteBounds([null, undefined, [0, 0], [Number.NaN, 40]])).toBeNull();
  });
});
