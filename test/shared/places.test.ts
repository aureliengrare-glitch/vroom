import { describe, expect, it } from 'vitest';
import { classifyCharge } from '../../src/shared/charging.ts';
import {
  computePlaceSuggestions,
  matchChargePlace,
  matchParkingPlace,
  matchPlace,
  matchSentryPlace,
  matchTripPlaces,
  type Place,
  placeCircleGeoJson,
  placeDisplayName,
  SUGGESTION_KEY_PATTERN,
  suggestionClusterKey,
} from '../../src/shared/places.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import type { Charge, ParkingSession, SentryEvent, Trip } from '../../src/shared/upstream-types.ts';

/** Generic central Madrid landmarks (never real private addresses). */
const HOME_PT = { lat: 40.415, lon: -3.71 };
const WORK_PT = { lat: 40.4388, lon: -3.677 };
const SHOP_PT = { lat: 40.4253, lon: -3.6908 };
const AWAY_PT = { lat: 40.4722, lon: -3.6825 };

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
});

describe('computePlaceSuggestions', () => {
  it('proposes clusters with >= 3 visits across >= 2 distinct trips/sessions outside existing places', () => {
    const home = makePlace({ id: 1, kind: 'home', name: null, icon: 'home', ...HOME_PT });
    const trips = [
      { id: 1, start_lat: HOME_PT.lat, start_lon: HOME_PT.lon, end_lat: AWAY_PT.lat, end_lon: AWAY_PT.lon },
      { id: 2, start_lat: AWAY_PT.lat + 0.0002, start_lon: AWAY_PT.lon, end_lat: HOME_PT.lat, end_lon: HOME_PT.lon },
      { id: 3, start_lat: HOME_PT.lat, start_lon: HOME_PT.lon, end_lat: AWAY_PT.lat - 0.0002, end_lon: AWAY_PT.lon },
    ];
    const placesSnapshot = [home];
    const suggestions = computePlaceSuggestions({ trips, places: placesSnapshot });
    expect(suggestions).toHaveLength(1);
    const s = suggestions[0];
    expect(s?.visitCount).toBe(3);
    expect(s?.sourceCount).toBe(3);
    expect(s?.key).toMatch(SUGGESTION_KEY_PATTERN);
    // Opaque key never contains coordinates
    expect(s?.key).not.toContain('40.4');
    // Pure: never auto-creates places
    expect(placesSnapshot).toHaveLength(1);
  });

  it('requires at least 3 visits AND at least 2 distinct sources', () => {
    // 2 visits across 2 trips -> below minVisits (3)
    const twoVisits = [
      { id: 1, start_lat: AWAY_PT.lat, start_lon: AWAY_PT.lon, end_lat: HOME_PT.lat, end_lon: HOME_PT.lon },
      { id: 2, start_lat: AWAY_PT.lat, start_lon: AWAY_PT.lon, end_lat: HOME_PT.lat, end_lon: HOME_PT.lon },
    ];
    expect(computePlaceSuggestions({ trips: twoVisits, places: [] })).toEqual([]);

    // Same round trip twice at start+end = 2 visits from 1 source; add 1 more from same source still < 2 sources
    const oneSource = [
      { id: 10, start_lat: AWAY_PT.lat, start_lon: AWAY_PT.lon, end_lat: AWAY_PT.lat, end_lon: AWAY_PT.lon },
    ];
    expect(computePlaceSuggestions({ trips: oneSource, places: [], minVisits: 2, minSources: 2 })).toEqual([]);

    // Combine trip + parking + charge at the same spot = 3 visits, 3 distinct sources -> qualifies
    const mixed = computePlaceSuggestions({
      trips: [{ id: 1, start_lat: HOME_PT.lat, start_lon: HOME_PT.lon, end_lat: AWAY_PT.lat, end_lon: AWAY_PT.lon }],
      parking: [{ id: 1, lat: AWAY_PT.lat, lon: AWAY_PT.lon }],
      charges: [{ id: 1, lat: AWAY_PT.lat, lon: AWAY_PT.lon }],
      places: [],
    });
    expect(mixed).toHaveLength(1);
    expect(mixed[0]?.visitCount).toBe(3);
    expect(mixed[0]?.sourceCount).toBe(3);
  });

  it('excludes points inside existing places and dismissed clusters', () => {
    const existing = [makePlace({ id: 1, name: 'Office', ...AWAY_PT, radiusM: 150 })];
    const trips = [
      { id: 1, start_lat: AWAY_PT.lat, start_lon: AWAY_PT.lon, end_lat: SHOP_PT.lat, end_lon: SHOP_PT.lon },
      { id: 2, start_lat: AWAY_PT.lat, start_lon: AWAY_PT.lon, end_lat: SHOP_PT.lat, end_lon: SHOP_PT.lon },
      { id: 3, start_lat: AWAY_PT.lat, start_lon: AWAY_PT.lon, end_lat: SHOP_PT.lat, end_lon: SHOP_PT.lon },
    ];
    const first = computePlaceSuggestions({ trips, places: existing });
    expect(first).toHaveLength(1);
    const key = first[0]?.key ?? '';
    expect(key).toBe(suggestionClusterKey(SHOP_PT.lat, SHOP_PT.lon));

    const afterDismiss = computePlaceSuggestions({ trips, places: existing, dismissedKeys: [key] });
    expect(afterDismiss).toEqual([]);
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
