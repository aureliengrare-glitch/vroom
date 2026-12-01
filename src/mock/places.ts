/**
 * Seed data for local mock mode (`npm run dev:mock`).
 * Uses generic central Madrid coordinates matching src/mock/upstream.ts (never real locations).
 */
import { openAuthDatabase } from '../server/auth/store.ts';
import { SqlitePlacesStore } from '../server/places/store.ts';
import { SqliteSettingsStore } from '../server/settings/store.ts';
import type { CreatePlaceRequest } from '../shared/places.ts';

export const MOCK_HOME = {
  lat: 40.415,
  lon: -3.71,
  radiusM: 150,
} as const;

export const MOCK_USER_PLACES: readonly CreatePlaceRequest[] = [
  {
    name: 'Work',
    icon: 'work',
    lat: 40.4388,
    lon: -3.677,
    radiusM: 180,
  },
  {
    name: 'Supermarket',
    icon: 'shop',
    lat: 40.4253,
    lon: -3.6908,
    radiusM: 150,
  },
];

/**
 * Populate the local dev database with sample places when none exist yet.
 * Safe to call repeatedly: does nothing once any place or Home location exists.
 */
export function seedMockPlaces(dataDir: string, now = Date.now()): boolean {
  const db = openAuthDatabase(dataDir);
  try {
    const settings = new SqliteSettingsStore(db);
    const places = new SqlitePlacesStore(db);
    if (places.list().length > 0 || settings.get().homeLat !== null) {
      return false;
    }
    settings.update(
      {
        homeLat: MOCK_HOME.lat,
        homeLon: MOCK_HOME.lon,
        homeRadiusM: MOCK_HOME.radiusM,
      },
      now,
    );
    for (const place of MOCK_USER_PLACES) {
      places.create(place, now);
    }
    return true;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const dataDir = process.env.DATA_DIR ?? './data';
  const seeded = seedMockPlaces(dataDir);
  if (seeded) {
    process.stdout.write(`seeded mock places (Home + ${MOCK_USER_PLACES.length} places) in ${dataDir}\n`);
  }
}
