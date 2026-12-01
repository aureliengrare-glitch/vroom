/**
 * Offline GeoNames cities500 gazetteer loader and spatial grid lookup.
 *
 * Loads the bundled SQLite gazetteer (table `p`) once at server startup into an
 * in-memory 0.2° cell index, then closes the database file. Coordinates never
 * leave the server and are never logged.
 *
 * Place names: GeoNames (https://www.geonames.org/), CC BY 4.0.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { haversineM, isValidCoords } from '../../shared/places.ts';
import type { Logger } from '../logger.ts';

export const MAX_LOCALITY_DISTANCE_M = 15_000;
const CELL_DEG = 0.2;
const LAT_CELLS = Math.round(180 / CELL_DEG); // 900
const LON_CELLS = Math.round(360 / CELL_DEG); // 1800
const METRES_PER_DEG_LAT = 111_000;
const LAT_RADIUS_CELLS = Math.ceil(MAX_LOCALITY_DISTANCE_M / METRES_PER_DEG_LAT / CELL_DEG);
const DEFAULT_CACHE_MAX = 20_000;

export interface GazetteerRow {
  name: string;
  lat: number;
  lon: number;
  pop: number;
}

export interface Gazetteer {
  readonly size: number;
  lookupLocality(lat: number | null | undefined, lon: number | null | undefined): string | null;
}

function latToCell(lat: number): number {
  const idx = Math.floor((lat + 90) / CELL_DEG);
  if (idx < 0) return 0;
  if (idx >= LAT_CELLS) return LAT_CELLS - 1;
  return idx;
}

function lonToCell(lon: number): number {
  const raw = Math.floor((lon + 180) / CELL_DEG);
  return ((raw % LON_CELLS) + LON_CELLS) % LON_CELLS;
}

function cellKey(latCell: number, lonCell: number): number {
  return latCell * LON_CELLS + lonCell;
}

/** 4-decimal-place rounded coordinate key (~11 m resolution), normalizing -0 to 0. */
function cacheKey(lat: number, lon: number): string {
  const rLat = Math.round(lat * 10_000) || 0;
  const rLon = Math.round(lon * 10_000) || 0;
  return `${rLat},${rLon}`;
}

export class GridGazetteer implements Gazetteer {
  readonly #names: string[];
  readonly #lats: Float64Array;
  readonly #lons: Float64Array;
  readonly #pops: Int32Array;
  readonly #cells = new Map<number, number[]>();
  readonly #cache = new Map<string, string | null>();
  readonly #cacheMax: number;
  #computeCount = 0;

  constructor(rows: readonly GazetteerRow[], cacheMax = DEFAULT_CACHE_MAX) {
    const valid: GazetteerRow[] = [];
    for (const row of rows) {
      if (typeof row.name !== 'string') continue;
      const name = row.name.trim();
      if (!name || !isValidCoords(row.lat, row.lon)) continue;
      const pop = typeof row.pop === 'number' && Number.isFinite(row.pop) ? Math.trunc(row.pop) : 0;
      valid.push({ name, lat: row.lat, lon: row.lon, pop });
    }

    const n = valid.length;
    this.#names = new Array<string>(n);
    this.#lats = new Float64Array(n);
    this.#lons = new Float64Array(n);
    this.#pops = new Int32Array(n);
    this.#cacheMax = Math.max(0, cacheMax);

    for (let i = 0; i < n; i++) {
      const r = valid[i];
      if (!r) continue;
      this.#names[i] = r.name;
      this.#lats[i] = r.lat;
      this.#lons[i] = r.lon;
      this.#pops[i] = r.pop;

      const key = cellKey(latToCell(r.lat), lonToCell(r.lon));
      let bucket = this.#cells.get(key);
      if (!bucket) {
        bucket = [];
        this.#cells.set(key, bucket);
      }
      bucket.push(i);
    }
  }

  get size(): number {
    return this.#names.length;
  }

  /** Number of uncached spatial lookups executed (useful for cache-hit unit tests). */
  get computeCount(): number {
    return this.#computeCount;
  }

  /** Current number of cached coordinate entries. */
  get cacheSize(): number {
    return this.#cache.size;
  }

  lookupLocality(lat: number | null | undefined, lon: number | null | undefined): string | null {
    if (!isValidCoords(lat, lon) || typeof lon !== 'number') return null;

    const key = cacheKey(lat, lon);
    if (this.#cacheMax > 0 && this.#cache.has(key)) {
      return this.#cache.get(key) ?? null;
    }

    this.#computeCount += 1;
    const result = this.#search(lat, lon);

    if (this.#cacheMax > 0) {
      if (this.#cache.size >= this.#cacheMax) {
        const oldest = this.#cache.keys().next().value;
        if (oldest !== undefined) this.#cache.delete(oldest);
      }
      this.#cache.set(key, result);
    }
    return result;
  }

  #search(lat: number, lon: number): string | null {
    if (this.#names.length === 0) return null;

    const centerLatCell = latToCell(lat);
    const centerLonCell = lonToCell(lon);

    // Longitude degrees shrink by cos(lat) toward the poles; widen the longitude cell scan accordingly.
    const maxAbsLat = Math.min(89.9, Math.abs(lat) + MAX_LOCALITY_DISTANCE_M / METRES_PER_DEG_LAT);
    const cosLat = Math.cos((maxAbsLat * Math.PI) / 180);
    const lonDeltaDeg = Math.min(180, MAX_LOCALITY_DISTANCE_M / (METRES_PER_DEG_LAT * cosLat));
    const lonRadiusCells = Math.min(Math.floor(LON_CELLS / 2), Math.ceil(lonDeltaDeg / CELL_DEG));

    const minLatCell = Math.max(0, centerLatCell - LAT_RADIUS_CELLS);
    const maxLatCell = Math.min(LAT_CELLS - 1, centerLatCell + LAT_RADIUS_CELLS);

    let bestName: string | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    let bestPop = Number.NEGATIVE_INFINITY;

    for (let lc = minLatCell; lc <= maxLatCell; lc++) {
      for (let dLon = -lonRadiusCells; dLon <= lonRadiusCells; dLon++) {
        const lonCell = (((centerLonCell + dLon) % LON_CELLS) + LON_CELLS) % LON_CELLS;
        const bucket = this.#cells.get(cellKey(lc, lonCell));
        if (!bucket) continue;

        for (let b = 0; b < bucket.length; b++) {
          const idx = bucket[b];
          if (idx === undefined) continue;
          const pLat = this.#lats[idx];
          const pLon = this.#lons[idx];
          if (pLat === undefined || pLon === undefined) continue;

          const dist = haversineM(lat, lon, pLat, pLon);
          if (dist > MAX_LOCALITY_DISTANCE_M) continue;

          const name = this.#names[idx];
          const pop = this.#pops[idx] ?? 0;
          if (name === undefined) continue;

          if (
            bestName === null ||
            dist < bestDist ||
            (dist === bestDist && (pop > bestPop || (pop === bestPop && name < bestName)))
          ) {
            bestName = name;
            bestDist = dist;
            bestPop = pop;
          }
        }
      }
    }

    return bestName;
  }
}

export function createEmptyGazetteer(): GridGazetteer {
  return new GridGazetteer([]);
}

/** Load all gazetteer rows from an already-opened SQLite database (table `p`). */
export function loadGazetteerFromDatabase(db: DatabaseSync, cacheMax = DEFAULT_CACHE_MAX): GridGazetteer {
  const rows = db.prepare('SELECT name, lat, lon, pop FROM p').all() as unknown as GazetteerRow[];
  return new GridGazetteer(rows, cacheMax);
}

/**
 * Open a GeoNames SQLite gazetteer file (`.sqlite` or `.sqlite.gz`) read-only, load its
 * places into memory, and close the file immediately. Missing or unreadable files log a
 * warning and fall back to an empty gazetteer without throwing.
 */
export function loadGazetteerFromFile(filePath: string, logger?: Pick<Logger, 'info' | 'warn'>): GridGazetteer {
  const trimmed = filePath.trim();
  if (!trimmed || !existsSync(trimmed)) {
    logger?.warn('gazetteer file missing; offline city/village labels disabled', { path: trimmed || '(unset)' });
    return createEmptyGazetteer();
  }

  let tempDir: string | null = null;
  let dbPath = trimmed;
  let db: DatabaseSync | null = null;

  try {
    if (trimmed.endsWith('.gz')) {
      tempDir = mkdtempSync(join(tmpdir(), 'vroom-geonames-'));
      dbPath = join(tempDir, 'cities500.sqlite');
      writeFileSync(dbPath, gunzipSync(readFileSync(trimmed)));
    }
    db = new DatabaseSync(dbPath, { readOnly: true });
    const gazetteer = loadGazetteerFromDatabase(db);
    logger?.info('gazetteer loaded', { places: gazetteer.size });
    return gazetteer;
  } catch (err) {
    logger?.warn('failed to load gazetteer; offline city/village labels disabled', {
      err: err instanceof Error ? err.message : String(err),
    });
    return createEmptyGazetteer();
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors during cleanup.
    }
    if (tempDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup errors.
      }
    }
  }
}
