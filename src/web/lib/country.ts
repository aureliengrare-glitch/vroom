/**
 * 100% offline ISO 3166-1 alpha-2 country lookup from trip start/end coordinates.
 * Uses bundled country boundaries from @rapideditor/country-coder — never calls any
 * external geocoder or network service, and never inspects Tesla navigation destination fields.
 */
import { iso1A2Code } from '@rapideditor/country-coder';
import type { Trip } from '../../shared/upstream-types.ts';
import { getLocale } from './format.ts';

export interface TripCountries {
  start: string | null;
  end: string | null;
  /** Deduplicated non-null ISO 3166-1 alpha-2 codes in start-then-end order. */
  codes: readonly string[];
}

export interface CountryOption {
  code: string;
  name: string;
  count: number;
}

const displayNamesCache = new Map<string, Intl.DisplayNames | null>();

function getRegionDisplayNames(locale: string): Intl.DisplayNames | null {
  if (displayNamesCache.has(locale)) return displayNamesCache.get(locale) ?? null;
  let fmt: Intl.DisplayNames | null = null;
  try {
    if (typeof Intl.DisplayNames === 'function') {
      fmt = new Intl.DisplayNames([locale], { type: 'region' });
    }
  } catch {
    fmt = null;
  }
  displayNamesCache.set(locale, fmt);
  return fmt;
}

/**
 * Resolve an ISO 3166-1 alpha-2 country code (e.g. "ES", "FR") from WGS84 lat/lon,
 * or null when coordinates are missing, out of range, or outside any country polygon.
 */
export function countryCodeForCoords(lat: number | null | undefined, lon: number | null | undefined): string | null {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return null;
  }
  // @rapideditor/country-coder expects GeoJSON [lon, lat] order.
  const code = iso1A2Code([lon, lat]);
  return typeof code === 'string' && /^[A-Z]{2}$/.test(code) ? code : null;
}

/** Resolve start and end countries of a trip from start_lat/lon and end_lat/lon only. */
export function tripCountries(trip: Pick<Trip, 'start_lat' | 'start_lon' | 'end_lat' | 'end_lon'>): TripCountries {
  const start = countryCodeForCoords(trip.start_lat, trip.start_lon);
  const end = countryCodeForCoords(trip.end_lat, trip.end_lon);
  const codes: string[] = [];
  if (start) codes.push(start);
  if (end && end !== start) codes.push(end);
  return { start, end, codes };
}

/** Pre-compute country lookups for a list of trips, keyed by trip id. */
export function indexTripCountries(trips: readonly Trip[]): ReadonlyMap<number, TripCountries> {
  const map = new Map<number, TripCountries>();
  for (const trip of trips) {
    map.set(trip.id, tripCountries(trip));
  }
  return map;
}

/** Localized country name via Intl.DisplayNames (falls back to the ISO code). */
export function formatCountryName(code: string, locale = getLocale()): string {
  const normalized = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(normalized)) return normalized;
  const fmt = getRegionDisplayNames(locale);
  if (!fmt) return normalized;
  try {
    return fmt.of(normalized) ?? normalized;
  } catch {
    return normalized;
  }
}

/** Compact cross-border badge label (e.g. "ES → FR"), or null unless start and end differ. */
export function formatCrossBorderLabel(countries: TripCountries | undefined): string | null {
  if (!countries?.start || !countries.end || countries.start === countries.end) return null;
  return `${countries.start} → ${countries.end}`;
}

/**
 * Distinct countries present across trips, sorted by trip count descending then localized name.
 * Optionally includes an active country code even if zero trips currently match it.
 */
export function listAvailableCountries(
  trips: readonly Trip[],
  countryIndex?: ReadonlyMap<number, TripCountries>,
  selectedCode?: string | null,
  locale = getLocale(),
): CountryOption[] {
  const counts = new Map<string, number>();
  for (const trip of trips) {
    const info = countryIndex?.get(trip.id) ?? tripCountries(trip);
    for (const code of info.codes) {
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
  }
  if (selectedCode && /^[A-Z]{2}$/.test(selectedCode) && !counts.has(selectedCode)) {
    counts.set(selectedCode, 0);
  }
  const options: CountryOption[] = [];
  for (const [code, count] of counts) {
    options.push({ code, name: formatCountryName(code, locale), count });
  }
  options.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, locale));
  return options;
}
