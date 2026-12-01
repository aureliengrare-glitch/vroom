import { describe, expect, it } from 'vitest';
import { classifyCharge } from '../../src/shared/charging.ts';
import {
  matchChargePlace,
  matchParkingPlace,
  matchPlace,
  matchSentryPlace,
  matchTripPlaces,
  type Place,
  placeCircleGeoJson,
  placeDisplayName,
  resolveChargeLocationBadge,
  resolvePlaceLabel,
  resolveTripPlaceLabels,
} from '../../src/shared/places.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import type { Charge, ParkingSession, SentryEvent, Trip } from '../../src/shared/upstream-types.ts';

/** Generic central Madrid landmarks (never real private addresses). */
const HOME_PT = { lat: 40.415, lon: -3.71 };
const WORK_PT = { lat: 40.4388, lon: -3.677 };
const SHOP_PT = { lat: 40.4253, lon: -3.6908 };

function makePlace(patch: Partial<Place> & Pick<Place, 'id' | 'lat' | 'lon'>): Place {
  return {
    kind: 'user',
    name: `Place ${patch.id}`,
    icon: 'pin',
    radiusM: 150,
    createdAt: 1000,
    updatedAt: 1000,
    ...patch,
  };
}

describe('matchPlace and overlap tie-breaking', () => {
  it('returns null for missing, NaN, or out-of-range coordinates', () => {
    const places = [makePlace({ id: 1, kind: 'home', name: null, icon: 'home', ...HOME_PT })];
    expect(matchPlace(null, null, places)).toBeNull();
    expect(matchPlace(undefined, HOME_PT.lon, places)).toBeNull();
    expect(matchPlace(Number.NaN, HOME_PT.lon, places)).toBeNull();
    expect(matchPlace(95, HOME_PT.lon, places)).toBeNull();
    expect(matchPlace(HOME_PT.lat, 185, places)).toBeNull();
    expect(matchPlace(HOME_PT.lat, HOME_PT.lon, [])).toBeNull();
  });

  it('prefers closest centre when two places overlap', () => {
    const closer = makePlace({ id: 2, name: 'Closer', lat: 40.4152, lon: -3.71, radiusM: 300 });
    const farther = makePlace({ id: 1, kind: 'home', name: null, icon: 'home', lat: 40.415, lon: -3.71, radiusM: 300 });
    // Query right on top of `closer` (about 22 m north of `farther`)
    expect(matchPlace(40.4152, -3.71, [farther, closer])?.id).toBe(2);
    expect(matchPlace(40.415, -3.71, [farther, closer])?.id).toBe(1);
  });

  it('prefers smaller radius when distances to centre are equal', () => {
    const small = makePlace({ id: 10, name: 'Small', ...HOME_PT, radiusM: 100 });
    const big = makePlace({ id: 1, kind: 'home', name: null, icon: 'home', ...HOME_PT, radiusM: 300 });
    expect(matchPlace(HOME_PT.lat, HOME_PT.lon, [big, small])?.id).toBe(10);
  });

  it('prefers Home when distance and radius are equal', () => {
    const user = makePlace({ id: 1, name: 'Garage', ...HOME_PT, radiusM: 150 });
    const home = makePlace({ id: 5, kind: 'home', name: null, icon: 'home', ...HOME_PT, radiusM: 150 });
    expect(matchPlace(HOME_PT.lat, HOME_PT.lon, [user, home])?.id).toBe(5);
  });

  it('prefers lowest id when distance, radius, and kind are equal', () => {
    const high = makePlace({ id: 9, name: 'B', ...WORK_PT, radiusM: 150 });
    const low = makePlace({ id: 3, name: 'A', ...WORK_PT, radiusM: 150 });
    expect(matchPlace(WORK_PT.lat, WORK_PT.lon, [high, low])?.id).toBe(3);
  });

  it('matches trip start/end, charge, parking session, and sentry event on read', () => {
    const home = makePlace({ id: 1, kind: 'home', name: null, icon: 'home', ...HOME_PT });
    const work = makePlace({ id: 2, name: 'Work', icon: 'work', ...WORK_PT });
    const shop = makePlace({ id: 3, name: 'Shop', icon: 'shop', ...SHOP_PT });
    const places = [home, work, shop];

    const trip = {
      start_lat: HOME_PT.lat,
      start_lon: HOME_PT.lon,
      end_lat: WORK_PT.lat,
      end_lon: WORK_PT.lon,
    } as Pick<Trip, 'start_lat' | 'start_lon' | 'end_lat' | 'end_lon'>;
    const matchedTrip = matchTripPlaces(trip, places);
    expect(matchedTrip.start?.id).toBe(1);
    expect(matchedTrip.end?.id).toBe(2);

    const charge = { lat: SHOP_PT.lat, lon: SHOP_PT.lon } as Pick<Charge, 'lat' | 'lon'>;
    expect(matchChargePlace(charge, places)?.id).toBe(3);

    const parking = { lat: WORK_PT.lat, lon: WORK_PT.lon } as Pick<ParkingSession, 'lat' | 'lon'>;
    expect(matchParkingPlace(parking, places)?.id).toBe(2);

    const sentry = { lat: HOME_PT.lat, lon: HOME_PT.lon } as Pick<SentryEvent, 'lat' | 'lon'>;
    expect(matchSentryPlace(sentry, places)?.id).toBe(1);

    expect(matchChargePlace({ lat: null, lon: null }, places)).toBeNull();
    expect(placeDisplayName(home, 'Maison')).toBe('Maison');
    expect(placeDisplayName({ kind: 'home', name: 'Villa' }, 'Maison')).toBe('Villa');
    expect(placeDisplayName(work, 'Maison')).toBe('Work');
  });

  it('keeps charging class home strictly reserved for Home, not other named places', () => {
    const settings = { ...DEFAULT_SETTINGS, homeLat: HOME_PT.lat, homeLon: HOME_PT.lon, homeRadiusM: 150 };
    const work = makePlace({ id: 2, name: 'Work', icon: 'work', ...WORK_PT });
    const acAtWork = { charger_class: 'ac' as const, charger_type: 'ac', lat: WORK_PT.lat, lon: WORK_PT.lon };
    const acAtHome = { charger_class: 'ac' as const, charger_type: 'ac', lat: HOME_PT.lat, lon: HOME_PT.lon };

    expect(classifyCharge(acAtHome, settings)).toBe('home');
    expect(classifyCharge(acAtWork, settings)).toBe('ac_other');
    expect(matchChargePlace(acAtWork, [work])?.name).toBe('Work');
  });
  it('builds a closed GeoJSON circle polygon for the map radius preview', () => {
    const feature = placeCircleGeoJson(HOME_PT.lat, HOME_PT.lon, 200, 24);
    const ring = feature.geometry.coordinates[0] ?? [];
    expect(feature.geometry.type).toBe('Polygon');
    expect(ring).toHaveLength(25);
    expect(ring[0]?.[0]).toBeCloseTo(ring[24]?.[0] ?? 0, 8);
    expect(ring[0]?.[1]).toBeCloseTo(ring[24]?.[1] ?? 0, 8);
  });
});

describe('place + offline locality display priority', () => {
  const VALENCIA_PT = { lat: 39.47, lon: -0.377 };

  it('always prefers a named place overlapping a city center over the server locality', () => {
    const homeInValencia = makePlace({
      id: 1,
      kind: 'home',
      name: 'Maison',
      icon: 'home',
      ...VALENCIA_PT,
      radiusM: 200,
    });
    const workInMadrid = makePlace({
      id: 2,
      name: 'Office',
      icon: 'work',
      lat: 40.4168,
      lon: -3.7038,
      radiusM: 200,
    });

    // Named place overlapping Valencia city center wins over locality "Valencia"
    expect(resolvePlaceLabel(homeInValencia, 'Home', 'Valencia', 'Fallback')).toBe('Maison');
    expect(resolvePlaceLabel(workInMadrid, 'Home', 'Madrid', 'Fallback')).toBe('Office');

    // No named place -> server locality wins over existing fallback
    expect(resolvePlaceLabel(null, 'Home', 'Valencia', 'Fallback')).toBe('Valencia');

    // No named place and null/blank locality -> existing fallback wins
    expect(resolvePlaceLabel(null, 'Home', null, 'Fallback')).toBe('Fallback');
    expect(resolvePlaceLabel(null, 'Home', '   ', 'Fallback')).toBe('Fallback');
    expect(resolvePlaceLabel(null, 'Home', null, null)).toBeNull();
  });

  it('resolves trip start/end labels with named place > locality > null (for dest_name/date fallback)', () => {
    const home = makePlace({ id: 1, kind: 'home', name: null, icon: 'home', ...HOME_PT });
    const places = [home];

    // Home -> unnamed arrival in Valencia
    const resolved = resolveTripPlaceLabels(
      {
        start_lat: HOME_PT.lat,
        start_lon: HOME_PT.lon,
        end_lat: VALENCIA_PT.lat,
        end_lon: VALENCIA_PT.lon,
        start_locality: 'Madrid',
        end_locality: 'Valencia',
      },
      places,
      'Maison',
    );
    expect(resolved.startPlace?.id).toBe(1);
    expect(resolved.endPlace).toBeNull();
    expect(resolved.startLabel).toBe('Maison');
    expect(resolved.endLabel).toBe('Valencia');

    // Neither named place nor locality (e.g. > 15 km offshore)
    const offshore = resolveTripPlaceLabels(
      {
        start_lat: 38.0,
        start_lon: 2.0,
        end_lat: 38.1,
        end_lon: 2.1,
        start_locality: null,
        end_locality: null,
      },
      places,
      'Maison',
    );
    expect(offshore.startLabel).toBeNull();
    expect(offshore.endLabel).toBeNull();
  });

  it('resolves charging location badge with named place > locality > none', () => {
    const home = makePlace({ id: 1, kind: 'home', name: null, icon: 'home', ...HOME_PT });
    const work = makePlace({ id: 2, name: 'Work', icon: 'work', ...WORK_PT });

    // Named place wins over locality
    expect(resolveChargeLocationBadge(work, 'Home', 'Madrid', 'ac_other', 'Other AC')).toEqual({
      kind: 'place',
      place: work,
      label: 'Work',
    });

    // Home place matching Home class suppresses duplicate badge without falling back to locality
    expect(resolveChargeLocationBadge(home, 'Home', 'Madrid', 'home', 'Home')).toBeNull();

    // Unnamed Supercharger falls back to server locality
    expect(resolveChargeLocationBadge(null, 'Home', 'Valencia', 'supercharger', 'Supercharger')).toEqual({
      kind: 'locality',
      label: 'Valencia',
    });

    // Unnamed with no locality returns null
    expect(resolveChargeLocationBadge(null, 'Home', null, 'dc', 'DC fast')).toBeNull();
  });
});
