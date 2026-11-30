import { describe, expect, it } from 'vitest';
import type { Trip } from '../../src/shared/upstream-types.ts';
import {
  countryCodeForCoords,
  formatCountryName,
  formatCrossBorderLabel,
  indexTripCountries,
  listAvailableCountries,
  tripCountries,
} from '../../src/web/lib/country.ts';

/** Well-known public city centres and public border points only (never real user addresses). */
const PUBLIC_POINTS = {
  madrid: { lat: 40.4168, lon: -3.7038 },
  paris: { lat: 48.8566, lon: 2.3522 },
  lisbon: { lat: 38.7223, lon: -9.1393 },
  andorraLaVella: { lat: 42.5063, lon: 1.5218 },
  rome: { lat: 41.9028, lon: 12.4964 },
  berlin: { lat: 52.52, lon: 13.405 },
  irunEsBorder: { lat: 43.3378, lon: -1.7888 },
  hendayeFrBorder: { lat: 43.3585, lon: -1.7744 },
  badajozEsBorder: { lat: 38.8794, lon: -6.9707 },
  elvasPtBorder: { lat: 38.8803, lon: -7.1631 },
  barcelonaCoast: { lat: 41.3851, lon: 2.1734 },
  midAtlantic: { lat: 30.0, lon: -30.0 },
};

function makeTrip(id: number, patch: Partial<Trip>): Trip {
  return {
    id,
    started_at: '2026-11-20T10:00:00Z',
    ended_at: '2026-11-20T11:00:00Z',
    start_lat: null,
    start_lon: null,
    end_lat: null,
    end_lon: null,
    start_odometer_km: null,
    end_odometer_km: null,
    distance_km: 50,
    start_soc: 80,
    end_soc: 70,
    max_speed_kmh: 100,
    dest_name: null,
    dest_lat: null,
    dest_lon: null,
    status: 'closed',
    ...patch,
  };
}

describe('offline country lookup', () => {
  it('resolves well-known European city centres offline', () => {
    expect(countryCodeForCoords(PUBLIC_POINTS.madrid.lat, PUBLIC_POINTS.madrid.lon)).toBe('ES');
    expect(countryCodeForCoords(PUBLIC_POINTS.paris.lat, PUBLIC_POINTS.paris.lon)).toBe('FR');
    expect(countryCodeForCoords(PUBLIC_POINTS.lisbon.lat, PUBLIC_POINTS.lisbon.lon)).toBe('PT');
    expect(countryCodeForCoords(PUBLIC_POINTS.andorraLaVella.lat, PUBLIC_POINTS.andorraLaVella.lon)).toBe('AD');
    expect(countryCodeForCoords(PUBLIC_POINTS.rome.lat, PUBLIC_POINTS.rome.lon)).toBe('IT');
    expect(countryCodeForCoords(PUBLIC_POINTS.berlin.lat, PUBLIC_POINTS.berlin.lon)).toBe('DE');
  });

  it('distinguishes ES/FR and ES/PT border towns and coastal cities', () => {
    expect(countryCodeForCoords(PUBLIC_POINTS.irunEsBorder.lat, PUBLIC_POINTS.irunEsBorder.lon)).toBe('ES');
    expect(countryCodeForCoords(PUBLIC_POINTS.hendayeFrBorder.lat, PUBLIC_POINTS.hendayeFrBorder.lon)).toBe('FR');
    expect(countryCodeForCoords(PUBLIC_POINTS.badajozEsBorder.lat, PUBLIC_POINTS.badajozEsBorder.lon)).toBe('ES');
    expect(countryCodeForCoords(PUBLIC_POINTS.elvasPtBorder.lat, PUBLIC_POINTS.elvasPtBorder.lon)).toBe('PT');
    expect(countryCodeForCoords(PUBLIC_POINTS.barcelonaCoast.lat, PUBLIC_POINTS.barcelonaCoast.lon)).toBe('ES');
  });

  it('returns null for ocean, missing, non-finite, or out-of-range coordinates', () => {
    expect(countryCodeForCoords(PUBLIC_POINTS.midAtlantic.lat, PUBLIC_POINTS.midAtlantic.lon)).toBeNull();
    expect(countryCodeForCoords(null, null)).toBeNull();
    expect(countryCodeForCoords(undefined, -3.7)).toBeNull();
    expect(countryCodeForCoords(Number.NaN, -3.7)).toBeNull();
    expect(countryCodeForCoords(95, 0)).toBeNull();
    expect(countryCodeForCoords(40, 200)).toBeNull();
  });

  it('computes trip countries from start/end coordinates only (ignoring dest coords)', () => {
    const domestic = tripCountries(
      makeTrip(1, {
        start_lat: PUBLIC_POINTS.madrid.lat,
        start_lon: PUBLIC_POINTS.madrid.lon,
        end_lat: PUBLIC_POINTS.barcelonaCoast.lat,
        end_lon: PUBLIC_POINTS.barcelonaCoast.lon,
        dest_lat: PUBLIC_POINTS.paris.lat,
        dest_lon: PUBLIC_POINTS.paris.lon,
      }),
    );
    expect(domestic).toEqual({ start: 'ES', end: 'ES', codes: ['ES'] });
    expect(formatCrossBorderLabel(domestic)).toBeNull();

    const crossBorder = tripCountries(
      makeTrip(2, {
        start_lat: PUBLIC_POINTS.irunEsBorder.lat,
        start_lon: PUBLIC_POINTS.irunEsBorder.lon,
        end_lat: PUBLIC_POINTS.hendayeFrBorder.lat,
        end_lon: PUBLIC_POINTS.hendayeFrBorder.lon,
      }),
    );
    expect(crossBorder).toEqual({ start: 'ES', end: 'FR', codes: ['ES', 'FR'] });
    expect(formatCrossBorderLabel(crossBorder)).toBe('ES → FR');

    const destOnly = tripCountries(
      makeTrip(3, {
        dest_lat: PUBLIC_POINTS.paris.lat,
        dest_lon: PUBLIC_POINTS.paris.lon,
      }),
    );
    expect(destOnly).toEqual({ start: null, end: null, codes: [] });
  });

  it('formats localized names with Intl.DisplayNames and lists available countries by frequency', () => {
    expect(formatCountryName('ES', 'en-GB')).toBe('Spain');
    expect(formatCountryName('FR', 'en-GB')).toBe('France');
    expect(formatCountryName('AD', 'en-GB')).toBe('Andorra');

    const trips = [
      makeTrip(1, {
        start_lat: PUBLIC_POINTS.madrid.lat,
        start_lon: PUBLIC_POINTS.madrid.lon,
        end_lat: PUBLIC_POINTS.barcelonaCoast.lat,
        end_lon: PUBLIC_POINTS.barcelonaCoast.lon,
      }),
      makeTrip(2, {
        start_lat: PUBLIC_POINTS.irunEsBorder.lat,
        start_lon: PUBLIC_POINTS.irunEsBorder.lon,
        end_lat: PUBLIC_POINTS.hendayeFrBorder.lat,
        end_lon: PUBLIC_POINTS.hendayeFrBorder.lon,
      }),
      makeTrip(3, {
        start_lat: PUBLIC_POINTS.andorraLaVella.lat,
        start_lon: PUBLIC_POINTS.andorraLaVella.lon,
        end_lat: PUBLIC_POINTS.andorraLaVella.lat,
        end_lon: PUBLIC_POINTS.andorraLaVella.lon,
      }),
    ];
    const index = indexTripCountries(trips);
    const list = listAvailableCountries(trips, index, 'IT', 'en-GB');
    expect(list).toEqual([
      { code: 'ES', name: 'Spain', count: 2 },
      { code: 'AD', name: 'Andorra', count: 1 },
      { code: 'FR', name: 'France', count: 1 },
      { code: 'IT', name: 'Italy', count: 0 },
    ]);
  });
});
