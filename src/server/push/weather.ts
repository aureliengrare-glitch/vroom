/**
 * Server-side Open-Meteo rain forecast client (public, no API key).
 * Privacy rule: coordinates are ALWAYS rounded to 2 decimal places (~1 km) before leaving the
 * server, and this client is ONLY called when the vehicle is parked with an open window.
 */

export interface RainForecast {
  /** Maximum precipitation probability (%) in the next 1-2 hours. */
  maxProbabilityPercent: number;
  /** Maximum hourly precipitation (mm) in the next 1-2 hours. */
  maxPrecipitationMm: number;
}

export interface WeatherClient {
  getRainForecast(lat: number, lon: number): Promise<RainForecast | null>;
}

const DEFAULT_CACHE_TTL_MS = 15 * 60_000;
const WEATHER_TIMEOUT_MS = 5000;

/** Round latitude/longitude to 2 decimal places (~1.1 km precision). */
export function roundCoordinate2(value: number): number {
  return Math.round(value * 100) / 100;
}

export class OpenMeteoClient implements WeatherClient {
  readonly #baseUrl: string;
  readonly #fetchFn: typeof fetch;
  readonly #now: () => number;
  readonly #cacheTtlMs: number;
  readonly #cache = new Map<string, { expiresAt: number; value: RainForecast }>();

  constructor(
    opts: {
      baseUrl?: string;
      fetchFn?: typeof fetch;
      now?: () => number;
      cacheTtlMs?: number;
    } = {},
  ) {
    this.#baseUrl = opts.baseUrl ?? 'https://api.open-meteo.com/v1/forecast';
    this.#fetchFn = opts.fetchFn ?? fetch;
    this.#now = opts.now ?? Date.now;
    this.#cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  async getRainForecast(lat: number, lon: number): Promise<RainForecast | null> {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const lat2 = roundCoordinate2(lat);
    const lon2 = roundCoordinate2(lon);
    const cacheKey = `${lat2.toFixed(2)},${lon2.toFixed(2)}`;
    const now = this.#now();

    const cached = this.#cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const url = new URL(this.#baseUrl);
    url.searchParams.set('latitude', lat2.toFixed(2));
    url.searchParams.set('longitude', lon2.toFixed(2));
    url.searchParams.set('hourly', 'precipitation_probability,precipitation');
    url.searchParams.set('forecast_hours', '3');
    url.searchParams.set('timezone', 'UTC');

    let res: Response;
    try {
      res = await this.#fetchFn(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS),
      });
    } catch {
      return null;
    }
    if (!res.ok) return null;

    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object') return null;
    const hourly = (parsed as { hourly?: Record<string, unknown> }).hourly;
    if (!hourly || typeof hourly !== 'object') return null;

    const probs = Array.isArray(hourly.precipitation_probability) ? hourly.precipitation_probability : [];
    const precips = Array.isArray(hourly.precipitation) ? hourly.precipitation : [];
    // Inspect the next 1-2 hours (indices 0, 1, 2).
    let maxProb = 0;
    let maxPrecip = 0;
    for (let i = 0; i < Math.min(3, Math.max(probs.length, precips.length)); i++) {
      const p = probs[i];
      if (typeof p === 'number' && Number.isFinite(p) && p > maxProb) maxProb = p;
      const mm = precips[i];
      if (typeof mm === 'number' && Number.isFinite(mm) && mm > maxPrecip) maxPrecip = mm;
    }
    const forecast: RainForecast = {
      maxProbabilityPercent: Math.round(maxProb),
      maxPrecipitationMm: Math.round(maxPrecip * 100) / 100,
    };
    this.#cache.set(cacheKey, { expiresAt: now + this.#cacheTtlMs, value: forecast });
    // Keep cache bounded
    if (this.#cache.size > 64) {
      for (const [k, v] of this.#cache) {
        if (v.expiresAt <= now) this.#cache.delete(k);
      }
    }
    return forecast;
  }
}
