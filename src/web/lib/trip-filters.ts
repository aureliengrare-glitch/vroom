/**
 * Pure filtering, sorting, active-chip labeling, and URL query persistence for the Trips
 * (Drives) view. All calendar-date, weekday, and day/night checks use the app time zone
 * from `getTimeZone()` in format.ts.
 */
import { isAtHome } from '../../shared/charging.ts';
import { findHomePlace, matchPlace, type Place, placeDisplayName } from '../../shared/places.ts';
import type { AppSettings } from '../../shared/settings.ts';
import type { Trip } from '../../shared/upstream-types.ts';
import { madridYmd } from './aggregate.ts';
import { formatCountryName, type TripCountries, tripCountries } from './country.ts';
import { durationMs, getTimeZone } from './format.ts';

/** Matches telemetry ingestor's MIN_WH_PER_KM_DISTANCE_KM. */
export const MIN_EFFICIENCY_DISTANCE_KM = 0.5;

export type DateRangePreset = '7d' | '30d' | 'month' | 'year' | 'custom';
export type DurationBucket = 'under15' | '15-60' | '1-3h' | 'over3h';
export type DistanceBucket = 'under10' | '10-50' | '50-150' | 'over150';
export type DayOfWeekFilter = 'weekday' | 'weekend';
export type TimeOfDayFilter = 'day' | 'night';
export type EfficiencyBucket = 'under150' | '150-200' | 'over200';
export type AssistedFilter = 'yes' | 'no' | 'mostly';
export type HomePlaceFilter = 'home_start' | 'home_end' | 'home_any';
export type PlaceFilterDirection = 'start' | 'end' | 'any';
export type PlaceIdFilter = `${number}:${PlaceFilterDirection}`;
export type PlaceFilter = HomePlaceFilter | PlaceIdFilter;
export type TempBucket = 'cold' | 'mild' | 'hot';
export type TripSort = 'newest' | 'oldest' | 'distance' | 'duration' | 'efficiency';

export interface ParsedPlaceFilter {
  target: 'home' | 'id';
  id: number | null;
  direction: PlaceFilterDirection;
}

const PLACE_ID_FILTER_RE = /^([1-9]\d*):(start|end|any)$/;

export function parsePlaceFilter(raw: string | null | undefined): ParsedPlaceFilter | null {
  if (!raw) return null;
  if (raw === 'home_start') return { target: 'home', id: null, direction: 'start' };
  if (raw === 'home_end') return { target: 'home', id: null, direction: 'end' };
  if (raw === 'home_any') return { target: 'home', id: null, direction: 'any' };
  const m = PLACE_ID_FILTER_RE.exec(raw);
  if (!m) return null;
  const id = Number(m[1]);
  if (!Number.isSafeInteger(id) || id < 1) return null;
  return { target: 'id', id, direction: m[2] as PlaceFilterDirection };
}

export function formatPlaceFilter(place: Pick<Place, 'id' | 'kind'>, direction: PlaceFilterDirection): PlaceFilter {
  if (place.kind === 'home') {
    return direction === 'start' ? 'home_start' : direction === 'end' ? 'home_end' : 'home_any';
  }
  return `${place.id}:${direction}`;
}

export interface TripFilters {
  range: DateRangePreset | null;
  /** Inclusive YYYY-MM-DD local date; used only when range === 'custom'. */
  from: string | null;
  /** Inclusive YYYY-MM-DD local date; used only when range === 'custom'. */
  to: string | null;
  duration: DurationBucket | null;
  distance: DistanceBucket | null;
  when: DayOfWeekFilter | null;
  light: TimeOfDayFilter | null;
  efficiency: EfficiencyBucket | null;
  assisted: AssistedFilter | null;
  place: PlaceFilter | null;
  /** Uppercase ISO 3166-1 alpha-2 code (e.g. "ES"). */
  country: string | null;
  temp: TempBucket | null;
  highway: boolean;
  sort: TripSort;
}

export const DEFAULT_TRIP_FILTERS: TripFilters = {
  range: null,
  from: null,
  to: null,
  duration: null,
  distance: null,
  when: null,
  light: null,
  efficiency: null,
  assisted: null,
  place: null,
  country: null,
  temp: null,
  highway: false,
  sort: 'newest',
};

export const FILTER_QUERY_KEYS = [
  'range',
  'from',
  'to',
  'duration',
  'distance',
  'when',
  'light',
  'efficiency',
  'assisted',
  'place',
  'country',
  'temp',
  'highway',
  'sort',
] as const;

const VALID_RANGES = new Set<string>(['7d', '30d', 'month', 'year', 'custom']);
const VALID_DURATIONS = new Set<string>(['under15', '15-60', '1-3h', 'over3h']);
const VALID_DISTANCES = new Set<string>(['under10', '10-50', '50-150', 'over150']);
const VALID_WHEN = new Set<string>(['weekday', 'weekend']);
const VALID_LIGHT = new Set<string>(['day', 'night']);
const VALID_EFFICIENCY = new Set<string>(['under150', '150-200', 'over200']);
const VALID_ASSISTED = new Set<string>(['yes', 'no', 'mostly']);
const VALID_TEMP = new Set<string>(['cold', 'mild', 'hot']);
const VALID_SORT = new Set<string>(['newest', 'oldest', 'distance', 'duration', 'efficiency']);

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_COUNTRY_RE = /^[A-Z]{2}$/;

/** Validate a calendar date string YYYY-MM-DD (rejecting impossible dates like 2026-02-30). */
export function isValidYmd(value: string | null | undefined): value is string {
  if (!value) return false;
  const match = YMD_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() + 1 === month && check.getUTCDate() === day;
}

function shiftYmdKey(year: number, month: number, day: number, deltaDays: number): string {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  key: string;
  /** 0 = Sunday .. 6 = Saturday in the app time zone. */
  weekday: number;
  /** 0..23 hour in the app time zone. */
  hour: number;
}

function localDateTimeParts(epochMs: number): LocalDateTimeParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: getTimeZone(),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(epochMs));
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? '1970');
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? '1');
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? '1');
  const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const hour = Number.isFinite(rawHour) ? rawHour % 24 : 0;
  const key = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { year, month, day, key, weekday, hour };
}

/** True when a trip is open (in progress) or lacks an end timestamp. */
export function isOpenTrip(trip: Pick<Trip, 'status' | 'ended_at'>): boolean {
  return trip.status === 'open' || trip.ended_at === null;
}

/** Closed-trip duration in ms, or null for open trips / missing or invalid timestamps. */
export function closedTripDurationMs(trip: Pick<Trip, 'status' | 'started_at' | 'ended_at'>): number | null {
  if (isOpenTrip(trip)) return null;
  return durationMs(trip.started_at, trip.ended_at);
}

/** True when a trip qualifies as highway (avg >= 80 km/h OR max >= 110 km/h). */
export function isHighwayTrip(trip: Pick<Trip, 'avg_speed_kmh' | 'max_speed_kmh'>): boolean {
  const avg = trip.avg_speed_kmh;
  const max = trip.max_speed_kmh;
  return (
    (typeof avg === 'number' && Number.isFinite(avg) && avg >= 80) ||
    (typeof max === 'number' && Number.isFinite(max) && max >= 110)
  );
}

function matchesDateRange(local: LocalDateTimeParts, filters: TripFilters, now: number): boolean {
  if (!filters.range) return true;
  const today = madridYmd(now);
  switch (filters.range) {
    case '7d': {
      const startKey = shiftYmdKey(today.year, today.month, today.day, -6);
      return local.key >= startKey && local.key <= today.key;
    }
    case '30d': {
      const startKey = shiftYmdKey(today.year, today.month, today.day, -29);
      return local.key >= startKey && local.key <= today.key;
    }
    case 'month':
      return local.year === today.year && local.month === today.month;
    case 'year':
      return local.year === today.year;
    case 'custom': {
      if (filters.from && local.key < filters.from) return false;
      if (filters.to && local.key > filters.to) return false;
      return true;
    }
  }
}

function matchesDuration(trip: Trip, bucket: DurationBucket): boolean {
  const ms = closedTripDurationMs(trip);
  if (ms === null) return false;
  const min = ms / 60_000;
  switch (bucket) {
    case 'under15':
      return min < 15;
    case '15-60':
      return min >= 15 && min < 60;
    case '1-3h':
      return min >= 60 && min < 180;
    case 'over3h':
      return min >= 180;
  }
}

function matchesDistance(trip: Trip, bucket: DistanceBucket): boolean {
  const km = trip.distance_km;
  if (typeof km !== 'number' || !Number.isFinite(km) || km < 0) return false;
  switch (bucket) {
    case 'under10':
      return km < 10;
    case '10-50':
      return km >= 10 && km < 50;
    case '50-150':
      return km >= 50 && km < 150;
    case 'over150':
      return km >= 150;
  }
}

function matchesEfficiency(trip: Trip, bucket: EfficiencyBucket): boolean {
  const wh = trip.wh_per_km;
  const km = trip.distance_km;
  if (
    typeof wh !== 'number' ||
    !Number.isFinite(wh) ||
    typeof km !== 'number' ||
    !Number.isFinite(km) ||
    km < MIN_EFFICIENCY_DISTANCE_KM
  ) {
    return false;
  }
  switch (bucket) {
    case 'under150':
      return wh < 150;
    case '150-200':
      return wh >= 150 && wh <= 200;
    case 'over200':
      return wh > 200;
  }
}

function matchesAssisted(trip: Trip, filter: AssistedFilter): boolean {
  const km = trip.assisted_km;
  const pct = trip.assisted_pct;
  switch (filter) {
    case 'yes':
      return typeof km === 'number' && Number.isFinite(km) && km > 0;
    case 'no':
      return typeof km === 'number' && Number.isFinite(km) && km === 0;
    case 'mostly':
      return typeof pct === 'number' && Number.isFinite(pct) && pct >= 50;
  }
}

function matchesPlace(trip: Trip, place: PlaceFilter, settings: AppSettings, places?: readonly Place[]): boolean {
  const parsed = parsePlaceFilter(place);
  if (!parsed) return false;

  let startMatch = false;
  let endMatch = false;

  if (parsed.target === 'home') {
    if (places !== undefined) {
      const home = findHomePlace(places);
      if (!home) return false;
      startMatch = matchPlace(trip.start_lat, trip.start_lon, places)?.id === home.id;
      endMatch = matchPlace(trip.end_lat, trip.end_lon, places)?.id === home.id;
    } else {
      startMatch = isAtHome(trip.start_lat, trip.start_lon, settings);
      endMatch = isAtHome(trip.end_lat, trip.end_lon, settings);
    }
  } else if (parsed.id !== null && places && places.length > 0) {
    startMatch = matchPlace(trip.start_lat, trip.start_lon, places)?.id === parsed.id;
    endMatch = matchPlace(trip.end_lat, trip.end_lon, places)?.id === parsed.id;
  }

  switch (parsed.direction) {
    case 'start':
      return startMatch;
    case 'end':
      return endMatch;
    case 'any':
      return startMatch || endMatch;
  }
}

function matchesTemp(trip: Trip, bucket: TempBucket): boolean {
  const temp = trip.avg_outside_temp_c;
  if (typeof temp !== 'number' || !Number.isFinite(temp)) return false;
  switch (bucket) {
    case 'cold':
      return temp < 10;
    case 'mild':
      return temp >= 10 && temp <= 25;
    case 'hot':
      return temp > 25;
  }
}

export interface FilterTripsOptions {
  settings: AppSettings;
  places?: readonly Place[];
  now?: number;
  countryIndex?: ReadonlyMap<number, TripCountries>;
}

/** Apply all active filters and sort order to a trip list without mutating the input array. */
export function filterAndSortTrips(trips: readonly Trip[], filters: TripFilters, options: FilterTripsOptions): Trip[] {
  const now = options.now ?? Date.now();
  const { settings, places, countryIndex } = options;
  const needsStartParts = Boolean(filters.range || filters.when || filters.light);

  const matched: Trip[] = [];
  for (const trip of trips) {
    // Open trips are excluded from duration filters and from duration sort.
    if (filters.sort === 'duration' && isOpenTrip(trip)) continue;

    if (needsStartParts) {
      const startMs = Date.parse(trip.started_at);
      if (!Number.isFinite(startMs)) continue;
      const local = localDateTimeParts(startMs);
      if (filters.range && !matchesDateRange(local, filters, now)) continue;
      if (filters.when) {
        const isWeekend = local.weekday === 0 || local.weekday === 6;
        if (filters.when === 'weekend' && !isWeekend) continue;
        if (filters.when === 'weekday' && isWeekend) continue;
      }
      if (filters.light) {
        const isDay = local.hour >= 7 && local.hour < 19;
        if (filters.light === 'day' && !isDay) continue;
        if (filters.light === 'night' && isDay) continue;
      }
    }

    if (filters.duration && !matchesDuration(trip, filters.duration)) continue;
    if (filters.distance && !matchesDistance(trip, filters.distance)) continue;
    if (filters.efficiency && !matchesEfficiency(trip, filters.efficiency)) continue;
    if (filters.assisted && !matchesAssisted(trip, filters.assisted)) continue;
    if (filters.place && !matchesPlace(trip, filters.place, settings, places)) continue;
    if (filters.country) {
      const info = countryIndex?.get(trip.id) ?? tripCountries(trip);
      if (!info.codes.includes(filters.country)) continue;
    }
    if (filters.temp && !matchesTemp(trip, filters.temp)) continue;
    if (filters.highway && !isHighwayTrip(trip)) continue;

    matched.push(trip);
  }

  if (filters.sort === 'newest') {
    return matched;
  }

  return matched.sort((a, b) => compareTrips(a, b, filters.sort));
}

function compareNullableDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function compareNullableAsc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function finiteOrNull(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function compareTrips(a: Trip, b: Trip, sort: TripSort): number {
  switch (sort) {
    case 'newest':
      return compareNullableDesc(finiteOrNull(Date.parse(a.started_at)), finiteOrNull(Date.parse(b.started_at)));
    case 'oldest':
      return compareNullableAsc(finiteOrNull(Date.parse(a.started_at)), finiteOrNull(Date.parse(b.started_at)));
    case 'distance':
      return compareNullableDesc(finiteOrNull(a.distance_km), finiteOrNull(b.distance_km));
    case 'duration':
      return compareNullableDesc(closedTripDurationMs(a), closedTripDurationMs(b));
    case 'efficiency':
      return compareNullableAsc(finiteOrNull(a.wh_per_km), finiteOrNull(b.wh_per_km));
  }
}

/** Count active filter criteria (excluding sort). */
export function activeFilterCount(filters: TripFilters): number {
  let count = 0;
  if (filters.range && (filters.range !== 'custom' || filters.from || filters.to)) count += 1;
  if (filters.duration) count += 1;
  if (filters.distance) count += 1;
  if (filters.when) count += 1;
  if (filters.light) count += 1;
  if (filters.efficiency) count += 1;
  if (filters.assisted) count += 1;
  if (filters.place) count += 1;
  if (filters.country) count += 1;
  if (filters.temp) count += 1;
  if (filters.highway) count += 1;
  return count;
}

export function hasActiveFilters(filters: TripFilters): boolean {
  return activeFilterCount(filters) > 0;
}

/** Parse URL search string into TripFilters, safely ignoring invalid or unknown parameters. */
export function parseTripFilters(search: string): TripFilters {
  const params = new URLSearchParams(search);
  const next: TripFilters = { ...DEFAULT_TRIP_FILTERS };

  const rawRange = params.get('range');
  if (rawRange && VALID_RANGES.has(rawRange)) {
    const range = rawRange as DateRangePreset;
    if (range === 'custom') {
      const from = params.get('from');
      const to = params.get('to');
      const validFrom = isValidYmd(from) ? from : null;
      const validTo = isValidYmd(to) ? to : null;
      if (validFrom || validTo) {
        next.range = 'custom';
        next.from = validFrom;
        next.to = validTo;
      }
    } else {
      next.range = range;
    }
  }

  const rawDuration = params.get('duration');
  if (rawDuration && VALID_DURATIONS.has(rawDuration)) {
    next.duration = rawDuration as DurationBucket;
  }

  const rawDistance = params.get('distance');
  if (rawDistance && VALID_DISTANCES.has(rawDistance)) {
    next.distance = rawDistance as DistanceBucket;
  }

  const rawWhen = params.get('when');
  if (rawWhen && VALID_WHEN.has(rawWhen)) {
    next.when = rawWhen as DayOfWeekFilter;
  }

  const rawLight = params.get('light');
  if (rawLight && VALID_LIGHT.has(rawLight)) {
    next.light = rawLight as TimeOfDayFilter;
  }

  const rawEfficiency = params.get('efficiency');
  if (rawEfficiency && VALID_EFFICIENCY.has(rawEfficiency)) {
    next.efficiency = rawEfficiency as EfficiencyBucket;
  }

  const rawAssisted = params.get('assisted');
  if (rawAssisted && VALID_ASSISTED.has(rawAssisted)) {
    next.assisted = rawAssisted as AssistedFilter;
  }

  const rawPlace = params.get('place');
  if (rawPlace && parsePlaceFilter(rawPlace)) {
    next.place = rawPlace as PlaceFilter;
  }

  const rawCountry = params.get('country')?.trim().toUpperCase() ?? null;
  if (rawCountry && ISO_COUNTRY_RE.test(rawCountry)) {
    next.country = rawCountry;
  }

  const rawTemp = params.get('temp');
  if (rawTemp && VALID_TEMP.has(rawTemp)) {
    next.temp = rawTemp as TempBucket;
  }

  if (params.get('highway') === '1') {
    next.highway = true;
  }

  const rawSort = params.get('sort');
  if (rawSort && VALID_SORT.has(rawSort)) {
    next.sort = rawSort as TripSort;
  }

  return next;
}

/**
 * Serialize TripFilters to a query string (including leading `?`, or empty string when default).
 * Preserves unrelated query parameters from `existingSearch` if provided.
 */
export function serializeTripFilters(filters: TripFilters, existingSearch = ''): string {
  const params = new URLSearchParams(existingSearch);
  for (const key of FILTER_QUERY_KEYS) {
    params.delete(key);
  }

  if (filters.range) {
    if (filters.range === 'custom') {
      const validFrom = isValidYmd(filters.from) ? filters.from : null;
      const validTo = isValidYmd(filters.to) ? filters.to : null;
      if (validFrom || validTo) {
        params.set('range', 'custom');
        if (validFrom) params.set('from', validFrom);
        if (validTo) params.set('to', validTo);
      }
    } else {
      params.set('range', filters.range);
    }
  }
  if (filters.duration) params.set('duration', filters.duration);
  if (filters.distance) params.set('distance', filters.distance);
  if (filters.when) params.set('when', filters.when);
  if (filters.light) params.set('light', filters.light);
  if (filters.efficiency) params.set('efficiency', filters.efficiency);
  if (filters.assisted) params.set('assisted', filters.assisted);
  if (filters.place) params.set('place', filters.place);
  if (filters.country && ISO_COUNTRY_RE.test(filters.country)) {
    params.set('country', filters.country);
  }
  if (filters.temp) params.set('temp', filters.temp);
  if (filters.highway) params.set('highway', '1');
  if (filters.sort !== 'newest') params.set('sort', filters.sort);

  const str = params.toString();
  return str ? `?${str}` : '';
}

export interface ActiveFilterChip {
  key: string;
  label: string;
  clear: (filters: TripFilters) => TripFilters;
}

const DURATION_LABEL: Record<DurationBucket, string> = {
  under15: '< 15 min',
  '15-60': '15–60 min',
  '1-3h': '1–3 h',
  over3h: '3 h+',
};

const DISTANCE_LABEL: Record<DistanceBucket, string> = {
  under10: '< 10 km',
  '10-50': '10–50 km',
  '50-150': '50–150 km',
  over150: '150+ km',
};

const EFFICIENCY_LABEL: Record<EfficiencyBucket, string> = {
  under150: '< 150 Wh/km',
  '150-200': '150–200 Wh/km',
  over200: '> 200 Wh/km',
};

const ASSISTED_LABEL: Record<AssistedFilter, string> = {
  yes: 'With assisted',
  no: 'Without assisted',
  mostly: 'Mostly assisted',
};

const PLACE_LABEL: Record<HomePlaceFilter, string> = {
  home_any: 'Home',
  home_start: 'From home',
  home_end: 'To home',
};

const TEMP_LABEL: Record<TempBucket, string> = {
  cold: 'Cold (< 10 °C)',
  mild: 'Mild (10–25 °C)',
  hot: 'Hot (> 25 °C)',
};

const SORT_LABEL: Record<TripSort, string> = {
  newest: 'Newest',
  oldest: 'Oldest',
  distance: 'Longest distance',
  duration: 'Longest duration',
  efficiency: 'Most efficient',
};

function formatPlaceChipLabel(place: PlaceFilter, places: readonly Place[], homeLabel = 'Home'): string {
  const parsed = parsePlaceFilter(place);
  if (!parsed) return place;
  if (parsed.target === 'home') {
    const home = findHomePlace(places);
    if (!home?.name) {
      return PLACE_LABEL[place as HomePlaceFilter];
    }
    const name = placeDisplayName(home, homeLabel);
    if (parsed.direction === 'start') return `From ${name}`;
    if (parsed.direction === 'end') return `To ${name}`;
    return name;
  }
  const found = places.find((p) => p.id === parsed.id);
  const name = found ? placeDisplayName(found, homeLabel) : `#${parsed.id}`;
  if (parsed.direction === 'start') return `From ${name}`;
  if (parsed.direction === 'end') return `To ${name}`;
  return name;
}

/** Build dismissible chips representing active filters and non-default sort. */
export function buildActiveFilterChips(filters: TripFilters, places: readonly Place[] = []): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];

  if (filters.range) {
    let label: string | null = null;
    if (filters.range === '7d') label = 'Last 7 days';
    else if (filters.range === '30d') label = 'Last 30 days';
    else if (filters.range === 'month') label = 'This month';
    else if (filters.range === 'year') label = 'This year';
    else if (filters.range === 'custom') {
      if (filters.from && filters.to) label = `${filters.from} → ${filters.to}`;
      else if (filters.from) label = `From ${filters.from}`;
      else if (filters.to) label = `Until ${filters.to}`;
    }
    if (label) {
      chips.push({
        key: 'range',
        label,
        clear: (f) => ({ ...f, range: null, from: null, to: null }),
      });
    }
  }

  if (filters.duration) {
    chips.push({
      key: 'duration',
      label: DURATION_LABEL[filters.duration],
      clear: (f) => ({ ...f, duration: null }),
    });
  }

  if (filters.distance) {
    chips.push({
      key: 'distance',
      label: DISTANCE_LABEL[filters.distance],
      clear: (f) => ({ ...f, distance: null }),
    });
  }

  if (filters.when) {
    chips.push({
      key: 'when',
      label: filters.when === 'weekend' ? 'Weekend' : 'Weekday',
      clear: (f) => ({ ...f, when: null }),
    });
  }

  if (filters.light) {
    chips.push({
      key: 'light',
      label: filters.light === 'day' ? 'Daytime' : 'Night',
      clear: (f) => ({ ...f, light: null }),
    });
  }

  if (filters.efficiency) {
    chips.push({
      key: 'efficiency',
      label: EFFICIENCY_LABEL[filters.efficiency],
      clear: (f) => ({ ...f, efficiency: null }),
    });
  }

  if (filters.assisted) {
    chips.push({
      key: 'assisted',
      label: ASSISTED_LABEL[filters.assisted],
      clear: (f) => ({ ...f, assisted: null }),
    });
  }

  if (filters.place) {
    chips.push({
      key: 'place',
      label: formatPlaceChipLabel(filters.place, places),
      clear: (f) => ({ ...f, place: null }),
    });
  }

  if (filters.country) {
    chips.push({
      key: 'country',
      label: formatCountryName(filters.country),
      clear: (f) => ({ ...f, country: null }),
    });
  }

  if (filters.temp) {
    chips.push({
      key: 'temp',
      label: TEMP_LABEL[filters.temp],
      clear: (f) => ({ ...f, temp: null }),
    });
  }

  if (filters.highway) {
    chips.push({
      key: 'highway',
      label: 'Highway',
      clear: (f) => ({ ...f, highway: false }),
    });
  }

  if (filters.sort !== 'newest') {
    chips.push({
      key: 'sort',
      label: `Sort: ${SORT_LABEL[filters.sort]}`,
      clear: (f) => ({ ...f, sort: 'newest' }),
    });
  }

  return chips;
}
