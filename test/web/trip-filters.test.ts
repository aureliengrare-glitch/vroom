import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE, DEFAULT_TIME_ZONE } from '../../src/shared/brand.ts';
import type { Place } from '../../src/shared/places.ts';
import { type AppSettings, DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import type { Trip } from '../../src/shared/upstream-types.ts';
import { configureFormat } from '../../src/web/lib/format.ts';
import {
  activeFilterCount,
  buildActiveFilterChips,
  DEFAULT_TRIP_FILTERS,
  filterAndSortTrips,
  formatPlaceFilter,
  hasActiveFilters,
  isHighwayTrip,
  isValidYmd,
  parsePlaceFilter,
  parseTripFilters,
  serializeTripFilters,
  type TripFilters,
} from '../../src/web/lib/trip-filters.ts';

/** Well-known public city centres for fixtures (never private addresses). */
const MADRID_SOL = { lat: 40.4168, lon: -3.7038 };
const MADRID_RETIRO = { lat: 40.4153, lon: -3.6844 }; // ~1.6 km east of Sol
const PARIS = { lat: 48.8566, lon: 2.3522 };
const LISBON = { lat: 38.7223, lon: -9.1393 };

const SETTINGS_WITH_HOME: AppSettings = {
  ...DEFAULT_SETTINGS,
  homeLat: MADRID_SOL.lat,
  homeLon: MADRID_SOL.lon,
  homeRadiusM: 150,
};

function makeTrip(id: number, patch: Partial<Trip> = {}): Trip {
  return {
    id,
    started_at: '2026-11-20T10:00:00Z',
    ended_at: '2026-11-20T10:30:00Z',
    start_lat: MADRID_SOL.lat,
    start_lon: MADRID_SOL.lon,
    end_lat: MADRID_RETIRO.lat,
    end_lon: MADRID_RETIRO.lon,
    start_odometer_km: 1000,
    end_odometer_km: 1020,
    distance_km: 20,
    start_soc: 80,
    end_soc: 75,
    max_speed_kmh: 90,
    avg_speed_kmh: 45,
    energy_used_kwh: 3.2,
    wh_per_km: 160,
    avg_outside_temp_c: 18,
    dest_name: null,
    dest_lat: null,
    dest_lon: null,
    assisted_km: 10,
    assisted_pct: 50,
    assisted_reset_detected: 0,
    status: 'closed',
    ...patch,
  };
}

function run(
  trips: Trip[],
  patch: Partial<TripFilters>,
  opts: { settings?: AppSettings; now?: number } = {},
): number[] {
  const filters: TripFilters = { ...DEFAULT_TRIP_FILTERS, ...patch };
  return filterAndSortTrips(trips, filters, {
    settings: opts.settings ?? SETTINGS_WITH_HOME,
    now: opts.now ?? Date.parse('2026-11-30T12:00:00Z'),
  }).map((t) => t.id);
}

afterEach(() => {
  configureFormat({ locale: DEFAULT_LOCALE, timeZone: DEFAULT_TIME_ZONE });
});

describe('trip date ranges & timezone sensitivity', () => {
  it('evaluates 7d, 30d, month, year, and custom inclusive ranges in the app time zone', () => {
    configureFormat({ locale: 'en-GB', timeZone: 'Europe/Madrid' });
    // Local date in Europe/Madrid: 2026-11-30 (CET = UTC+1)
    const now = Date.parse('2026-11-30T12:00:00Z');
    const trips = [
      // 2026-11-30 00:30 CET (23:30 UTC on Nov 29) -> inside 7d, 30d, month, year
      makeTrip(1, { started_at: '2026-11-29T23:30:00Z', ended_at: '2026-11-29T23:50:00Z' }),
      // 2026-11-24 00:15 CET (23:15 UTC on Nov 23) -> 7th calendar day inclusive (Nov 24..30)
      makeTrip(2, { started_at: '2026-11-23T23:15:00Z', ended_at: '2026-11-23T23:45:00Z' }),
      // 2026-11-23 23:45 CET (22:45 UTC on Nov 23) -> outside 7d, inside 30d & month
      makeTrip(3, { started_at: '2026-11-23T22:45:00Z', ended_at: '2026-11-23T23:00:00Z' }),
      // 2026-11-01 00:10 CET (23:10 UTC on Oct 31) -> inside 30d & month (Nov)
      makeTrip(4, { started_at: '2026-10-31T23:10:00Z', ended_at: '2026-10-31T23:30:00Z' }),
      // 2026-10-31 23:30 CET (22:30 UTC on Oct 31) -> outside 30d & month, inside year
      makeTrip(5, { started_at: '2026-10-31T22:30:00Z', ended_at: '2026-10-31T22:50:00Z' }),
      // 2025-12-31 23:30 CET -> previous year
      makeTrip(6, { started_at: '2025-12-31T22:30:00Z', ended_at: '2025-12-31T22:50:00Z' }),
    ];

    expect(run(trips, { range: '7d' }, { now })).toEqual([1, 2]);
    expect(run(trips, { range: '30d' }, { now })).toEqual([1, 2, 3, 4]);
    expect(run(trips, { range: 'month' }, { now })).toEqual([1, 2, 3, 4]);
    expect(run(trips, { range: 'year' }, { now })).toEqual([1, 2, 3, 4, 5]);
    expect(run(trips, { range: 'custom', from: '2026-11-01', to: '2026-11-23' }, { now })).toEqual([3, 4]);
    expect(run(trips, { range: 'custom', from: '2026-11-24', to: null }, { now })).toEqual([1, 2]);
    expect(run(trips, { range: 'custom', from: null, to: '2026-10-31' }, { now })).toEqual([5, 6]);
  });

  it('classifies weekday/weekend and day/night using the app time zone, not UTC', () => {
    configureFormat({ locale: 'en-GB', timeZone: 'Europe/Madrid' });
    // 2026-11-27 is Friday, 2026-11-28 is Saturday, 2026-11-29 is Sunday, 2026-11-30 is Monday (all CET = UTC+1)
    const trips = [
      // Friday 23:30 UTC = Saturday 00:30 CET -> weekend, night
      makeTrip(1, { started_at: '2026-11-27T23:30:00Z' }),
      // Sunday 23:30 UTC = Monday 00:30 CET -> weekday, night
      makeTrip(2, { started_at: '2026-11-29T23:30:00Z' }),
      // Monday 06:00 UTC = Monday 07:00 CET -> weekday, day (07:00 inclusive)
      makeTrip(3, { started_at: '2026-11-30T06:00:00Z' }),
      // Monday 05:59 UTC = Monday 06:59 CET -> weekday, night
      makeTrip(4, { started_at: '2026-11-30T05:59:00Z' }),
      // Saturday 17:59 UTC = Saturday 18:59 CET -> weekend, day
      makeTrip(5, { started_at: '2026-11-28T17:59:00Z' }),
      // Saturday 18:00 UTC = Saturday 19:00 CET -> weekend, night (19:00 exclusive)
      makeTrip(6, { started_at: '2026-11-28T18:00:00Z' }),
    ];

    expect(run(trips, { when: 'weekend' })).toEqual([1, 5, 6]);
    expect(run(trips, { when: 'weekday' })).toEqual([2, 3, 4]);
    expect(run(trips, { light: 'day' })).toEqual([3, 5]);
    expect(run(trips, { light: 'night' })).toEqual([1, 2, 4, 6]);

    // Switching to America/New_York (EST = UTC-5) flips boundaries cleanly
    configureFormat({ locale: 'en-US', timeZone: 'America/New_York' });
    // Trip 1 (Fri 23:30 UTC) is Fri 18:30 EST -> weekday + day!
    expect(run(trips, { when: 'weekday', light: 'day' })).toContain(1);
    expect(run(trips, { when: 'weekend' })).not.toContain(1);
  });
});

describe('duration, distance, efficiency, assisted, home, country, temp, highway filters', () => {
  it('filters duration buckets and excludes open trips from duration filters and duration sort', () => {
    const trips = [
      makeTrip(1, { started_at: '2026-11-20T10:00:00Z', ended_at: '2026-11-20T10:14:00Z' }), // 14 min
      makeTrip(2, { started_at: '2026-11-20T10:00:00Z', ended_at: '2026-11-20T10:15:00Z' }), // 15 min
      makeTrip(3, { started_at: '2026-11-20T10:00:00Z', ended_at: '2026-11-20T11:00:00Z' }), // 60 min (1 h)
      makeTrip(4, { started_at: '2026-11-20T10:00:00Z', ended_at: '2026-11-20T13:00:00Z' }), // 180 min (3 h)
      makeTrip(5, { started_at: '2026-11-20T10:00:00Z', ended_at: null, status: 'open' }), // open
      makeTrip(6, { started_at: '2026-11-20T10:00:00Z', ended_at: '2026-11-20T12:00:00Z', status: 'open' }), // status open
    ];

    expect(run(trips, { duration: 'under15' })).toEqual([1]);
    expect(run(trips, { duration: '15-60' })).toEqual([2]);
    expect(run(trips, { duration: '1-3h' })).toEqual([3]);
    expect(run(trips, { duration: 'over3h' })).toEqual([4]);
    // Duration sort excludes open trips completely
    expect(run(trips, { sort: 'duration' })).toEqual([4, 3, 2, 1]);
  });

  it('filters distance buckets and ignores missing distances', () => {
    const trips = [
      makeTrip(1, { distance_km: 9.9 }),
      makeTrip(2, { distance_km: 10 }),
      makeTrip(3, { distance_km: 50 }),
      makeTrip(4, { distance_km: 150 }),
      makeTrip(5, { distance_km: null }),
    ];

    expect(run(trips, { distance: 'under10' })).toEqual([1]);
    expect(run(trips, { distance: '10-50' })).toEqual([2]);
    expect(run(trips, { distance: '50-150' })).toEqual([3]);
    expect(run(trips, { distance: 'over150' })).toEqual([4]);
  });

  it('filters efficiency buckets and ignores missing wh_per_km or distance < 0.5 km', () => {
    const trips = [
      makeTrip(1, { distance_km: 20, wh_per_km: 149.9 }),
      makeTrip(2, { distance_km: 20, wh_per_km: 150 }),
      makeTrip(3, { distance_km: 20, wh_per_km: 200 }),
      makeTrip(4, { distance_km: 20, wh_per_km: 200.1 }),
      makeTrip(5, { distance_km: 0.49, wh_per_km: 120 }), // too short -> ignored
      makeTrip(6, { distance_km: 0.5, wh_per_km: 140 }), // exactly 0.5 -> allowed
      makeTrip(7, { distance_km: 20, wh_per_km: null }), // missing -> ignored
      makeTrip(8, { distance_km: null, wh_per_km: 140 }), // missing distance -> ignored
    ];

    expect(run(trips, { efficiency: 'under150' })).toEqual([1, 6]);
    expect(run(trips, { efficiency: '150-200' })).toEqual([2, 3]);
    expect(run(trips, { efficiency: 'over200' })).toEqual([4]);
  });

  it('filters assisted driving (with, without finite zero, mostly >= 50%)', () => {
    const trips = [
      makeTrip(1, { assisted_km: 0, assisted_pct: 0 }),
      makeTrip(2, { assisted_km: 5, assisted_pct: 25 }),
      makeTrip(3, { assisted_km: 15, assisted_pct: 50 }),
      makeTrip(4, { assisted_km: 40, assisted_pct: 80 }),
      makeTrip(5, { assisted_km: null, assisted_pct: null }),
    ];

    expect(run(trips, { assisted: 'yes' })).toEqual([2, 3, 4]);
    expect(run(trips, { assisted: 'no' })).toEqual([1]);
    expect(run(trips, { assisted: 'mostly' })).toEqual([3, 4]);
  });

  it('filters Home via isAtHome on start/end coordinates and never uses dest_name or dest coords', () => {
    const trips = [
      makeTrip(1, {
        start_lat: MADRID_SOL.lat,
        start_lon: MADRID_SOL.lon,
        end_lat: MADRID_RETIRO.lat,
        end_lon: MADRID_RETIRO.lon,
        dest_name: 'Office',
      }),
      makeTrip(2, {
        start_lat: MADRID_RETIRO.lat,
        start_lon: MADRID_RETIRO.lon,
        end_lat: MADRID_SOL.lat,
        end_lon: MADRID_SOL.lon,
        dest_name: null,
      }),
      // Away trip whose dest_name is "Home" and dest_lat/lon is home -> MUST NOT match
      makeTrip(3, {
        start_lat: MADRID_RETIRO.lat,
        start_lon: MADRID_RETIRO.lon,
        end_lat: MADRID_RETIRO.lat,
        end_lon: MADRID_RETIRO.lon,
        dest_name: 'Home',
        dest_lat: MADRID_SOL.lat,
        dest_lon: MADRID_SOL.lon,
      }),
    ];

    expect(run(trips, { place: 'home_start' })).toEqual([1]);
    expect(run(trips, { place: 'home_end' })).toEqual([2]);
    expect(run(trips, { place: 'home_any' })).toEqual([1, 2]);
    // When home is unset in settings, none match
    expect(run(trips, { place: 'home_any' }, { settings: DEFAULT_SETTINGS })).toEqual([]);
  });

  it('filters country offline by start or end country and excludes unknown-coord trips', () => {
    const trips = [
      makeTrip(1, {
        start_lat: MADRID_SOL.lat,
        start_lon: MADRID_SOL.lon,
        end_lat: MADRID_RETIRO.lat,
        end_lon: MADRID_RETIRO.lon,
      }),
      makeTrip(2, {
        start_lat: MADRID_SOL.lat,
        start_lon: MADRID_SOL.lon,
        end_lat: PARIS.lat,
        end_lon: PARIS.lon,
      }),
      makeTrip(3, {
        start_lat: LISBON.lat,
        start_lon: LISBON.lon,
        end_lat: LISBON.lat,
        end_lon: LISBON.lon,
      }),
      makeTrip(4, {
        start_lat: null,
        start_lon: null,
        end_lat: null,
        end_lon: null,
        dest_lat: MADRID_SOL.lat,
        dest_lon: MADRID_SOL.lon,
      }),
    ];

    expect(run(trips, { country: 'ES' })).toEqual([1, 2]);
    expect(run(trips, { country: 'FR' })).toEqual([2]);
    expect(run(trips, { country: 'PT' })).toEqual([3]);
  });

  it('filters outside temperature buckets and ignores missing temp', () => {
    const trips = [
      makeTrip(1, { avg_outside_temp_c: 9.9 }),
      makeTrip(2, { avg_outside_temp_c: 10 }),
      makeTrip(3, { avg_outside_temp_c: 25 }),
      makeTrip(4, { avg_outside_temp_c: 25.1 }),
      makeTrip(5, { avg_outside_temp_c: null }),
    ];

    expect(run(trips, { temp: 'cold' })).toEqual([1]);
    expect(run(trips, { temp: 'mild' })).toEqual([2, 3]);
    expect(run(trips, { temp: 'hot' })).toEqual([4]);
  });

  it('filters highway trips (avg >= 80 OR max >= 110 km/h) and excludes missing speeds', () => {
    const avgOnly = makeTrip(1, { avg_speed_kmh: 80, max_speed_kmh: 105 });
    const maxOnly = makeTrip(2, { avg_speed_kmh: 65, max_speed_kmh: 110 });
    const cityTrip = makeTrip(3, { avg_speed_kmh: 79.9, max_speed_kmh: 109.9 });
    const missingSpeeds = makeTrip(4, { avg_speed_kmh: null, max_speed_kmh: null });
    const maxAlone = makeTrip(5, { avg_speed_kmh: null, max_speed_kmh: 120 });
    const trips = [avgOnly, maxOnly, cityTrip, missingSpeeds, maxAlone];

    expect(isHighwayTrip(avgOnly)).toBe(true);
    expect(isHighwayTrip(cityTrip)).toBe(false);
    expect(isHighwayTrip(missingSpeeds)).toBe(false);
    expect(run(trips, { highway: true })).toEqual([1, 2, 5]);
  });
});

describe('trip sorts', () => {
  it('supports newest, oldest, distance, duration, and efficiency (missing values last)', () => {
    const trips = [
      makeTrip(1, {
        started_at: '2026-11-25T10:00:00Z',
        ended_at: '2026-11-25T10:20:00Z',
        distance_km: 15,
        wh_per_km: 190,
      }),
      makeTrip(2, {
        started_at: '2026-11-20T10:00:00Z',
        ended_at: '2026-11-20T12:00:00Z',
        distance_km: 140,
        wh_per_km: null,
      }),
      makeTrip(3, {
        started_at: '2026-11-22T10:00:00Z',
        ended_at: '2026-11-22T11:00:00Z',
        distance_km: null,
        wh_per_km: 135,
      }),
      makeTrip(4, {
        started_at: '2026-11-21T10:00:00Z',
        ended_at: '2026-11-21T10:40:00Z',
        distance_km: 55,
        wh_per_km: 155,
      }),
    ];

    // Newest keeps API order
    expect(run(trips, { sort: 'newest' })).toEqual([1, 2, 3, 4]);
    expect(run(trips, { sort: 'oldest' })).toEqual([2, 4, 3, 1]);
    expect(run(trips, { sort: 'distance' })).toEqual([2, 4, 1, 3]);
    expect(run(trips, { sort: 'duration' })).toEqual([2, 3, 4, 1]);
    expect(run(trips, { sort: 'efficiency' })).toEqual([3, 4, 1, 2]);
  });
});

describe('URL query parse/serialize and active filter chips', () => {
  it('round-trips all filters through URL search params cleanly', () => {
    const full: TripFilters = {
      range: 'custom',
      from: '2026-11-01',
      to: '2026-11-30',
      duration: '1-3h',
      distance: '50-150',
      when: 'weekend',
      light: 'day',
      efficiency: 'under150',
      assisted: 'mostly',
      place: 'home_start',
      country: 'ES',
      temp: 'mild',
      highway: true,
      sort: 'distance',
    };
    const qs = serializeTripFilters(full);
    expect(qs).toContain('range=custom');
    expect(qs).toContain('from=2026-11-01');
    expect(qs).toContain('to=2026-11-30');
    expect(qs).toContain('country=ES');
    expect(qs).toContain('highway=1');
    expect(qs).toContain('sort=distance');
    expect(parseTripFilters(qs)).toEqual(full);
    expect(activeFilterCount(full)).toBe(11);
    expect(hasActiveFilters(full)).toBe(true);
    expect(buildActiveFilterChips(full)).toHaveLength(12); // 11 filters + non-default sort
  });

  it('omits defaults, preserves unrelated params, and ignores junk query values', () => {
    expect(serializeTripFilters(DEFAULT_TRIP_FILTERS)).toBe('');
    expect(serializeTripFilters({ ...DEFAULT_TRIP_FILTERS, range: '30d' }, '?foo=bar&range=7d')).toBe(
      '?foo=bar&range=30d',
    );
    expect(
      parseTripFilters(
        '?range=bogus&duration=999&distance=far&when=friday&light=dusk&efficiency=fast&assisted=maybe&place=work&country=SPAIN&temp=boiling&highway=yes&sort=random',
      ),
    ).toEqual(DEFAULT_TRIP_FILTERS);
    // Lowercase country normalizes to uppercase; custom without valid dates drops range
    expect(parseTripFilters('?country=fr&range=custom&from=2026-02-30')).toEqual({
      ...DEFAULT_TRIP_FILTERS,
      country: 'FR',
    });
    expect(isValidYmd('2026-02-28')).toBe(true);
    expect(isValidYmd('2026-02-29')).toBe(false);
    expect(isValidYmd('2024-02-29')).toBe(true);
  });

  it('supports generalized place=<id>:start|end|any filters alongside backward-compatible home_* params', () => {
    const places: Place[] = [
      {
        id: 1,
        kind: 'home',
        name: null,
        icon: 'home',
        lat: MADRID_SOL.lat,
        lon: MADRID_SOL.lon,
        radiusM: 150,
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 7,
        kind: 'user',
        name: 'Work',
        icon: 'work',
        lat: MADRID_RETIRO.lat,
        lon: MADRID_RETIRO.lon,
        radiusM: 150,
        createdAt: 1000,
        updatedAt: 1000,
      },
    ];
    const trips = [
      makeTrip(1, {
        start_lat: MADRID_SOL.lat,
        start_lon: MADRID_SOL.lon,
        end_lat: MADRID_RETIRO.lat,
        end_lon: MADRID_RETIRO.lon,
      }),
      makeTrip(2, {
        start_lat: MADRID_RETIRO.lat,
        start_lon: MADRID_RETIRO.lon,
        end_lat: PARIS.lat,
        end_lon: PARIS.lon,
      }),
      makeTrip(3, {
        start_lat: PARIS.lat,
        start_lon: PARIS.lon,
        end_lat: MADRID_SOL.lat,
        end_lon: MADRID_SOL.lon,
      }),
    ];

    const byWorkStart = filterAndSortTrips(
      trips,
      { ...DEFAULT_TRIP_FILTERS, place: '7:start' },
      { settings: SETTINGS_WITH_HOME, places },
    ).map((t) => t.id);
    const byWorkEnd = filterAndSortTrips(
      trips,
      { ...DEFAULT_TRIP_FILTERS, place: '7:end' },
      { settings: SETTINGS_WITH_HOME, places },
    ).map((t) => t.id);
    const byWorkAny = filterAndSortTrips(
      trips,
      { ...DEFAULT_TRIP_FILTERS, place: '7:any' },
      { settings: SETTINGS_WITH_HOME, places },
    ).map((t) => t.id);
    const byHomeLegacy = filterAndSortTrips(
      trips,
      { ...DEFAULT_TRIP_FILTERS, place: 'home_any' },
      { settings: SETTINGS_WITH_HOME, places },
    ).map((t) => t.id);

    expect(byWorkStart).toEqual([2]);
    expect(byWorkEnd).toEqual([1]);
    expect(byWorkAny).toEqual([1, 2]);
    expect(byHomeLegacy).toEqual([1, 3]);

    // URL parse & serialize round-trip
    expect(parseTripFilters('?place=7:start').place).toBe('7:start');
    expect(parseTripFilters('?place=7:end').place).toBe('7:end');
    expect(parseTripFilters('?place=7:any').place).toBe('7:any');
    expect(parseTripFilters('?place=home_end').place).toBe('home_end');
    expect(parseTripFilters('?place=0:any').place).toBeNull();
    expect(parseTripFilters('?place=7:middle').place).toBeNull();
    expect(serializeTripFilters({ ...DEFAULT_TRIP_FILTERS, place: '7:end' })).toBe('?place=7%3Aend');
    expect(parseTripFilters(serializeTripFilters({ ...DEFAULT_TRIP_FILTERS, place: '7:end' })).place).toBe('7:end');

    expect(formatPlaceFilter(places[0] as Place, 'start')).toBe('home_start');
    expect(formatPlaceFilter(places[1] as Place, 'end')).toBe('7:end');
    expect(parsePlaceFilter('7:any')).toEqual({ target: 'id', id: 7, direction: 'any' });

    const chips = buildActiveFilterChips({ ...DEFAULT_TRIP_FILTERS, place: '7:start' }, places);
    expect(chips[0]?.label).toBe('From Work');
  });
});
