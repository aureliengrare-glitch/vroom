/**
 * Mock of the telemetry ingestor API for local dev (npm run dev:mock) and tests.
 * Serves fixtures with timestamps shifted so the newest one is "now", plus a generated
 * /events series. Fixture coordinates are generic Valencia-city points, not real car data.
 *
 * Env: MOCK_PORT (default 8797), MOCK_EMPTY=1 (empty trips/charges/events for empty states).
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type {
  ChargesResponse,
  EventsResponse,
  LatestResponse,
  TelemetryEvent,
  TripsResponse,
} from '../shared/upstream-types.ts';

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as T;

const latest = fixture<LatestResponse>('latest');
const trips = fixture<TripsResponse>('trips');
const charges = fixture<ChargesResponse>('charges');
const VIN = latest.vin;
const newest = Math.max(...latest.latest.map((s) => Date.parse(s.updated_at)));

/** Shift every ISO timestamp field by `deltaMs` (deep, only known timestamp keys). */
function shift<T>(value: T, deltaMs: number): T {
  const keys = new Set(['updated_at', 'started_at', 'ended_at', 'ts']);
  return JSON.parse(JSON.stringify(value), (k, v) =>
    keys.has(k) && typeof v === 'string' ? new Date(Date.parse(v) + deltaMs).toISOString() : v,
  ) as T;
}

/** Newest-first SOC/BatteryLevel series: 7 days, one point per 30 min, daily drive dips and a night charge. */
function generateEvents(signal: string, limit: number, now: number): TelemetryEvent[] {
  if (signal !== 'Soc' && signal !== 'BatteryLevel') return [];
  const out: TelemetryEvent[] = [];
  const step = 30 * 60_000;
  for (let i = 0; i < limit; i++) {
    const ts = now - i * step;
    const hour = new Date(ts).getUTCHours();
    const soc = Math.round((65 + 20 * Math.sin(ts / (24 * 3600_000)) + (hour < 6 ? 8 : 0)) * 10) / 10;
    out.push({ ts: new Date(ts).toISOString(), signal_name: signal, value_text: null, value_num: soc });
  }
  return out;
}

export function createMockUpstream(options: { empty?: boolean } = {}): Server {
  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://mock');
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 1000);
    const now = Date.now();
    const delta = now - 60_000 - newest; // newest signal = 1 min ago

    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') return send(405, { error: 'method not allowed' });

    switch (url.pathname) {
      case '/health':
        return send(200, {
          ok: true,
          events: 12345,
          trips: options.empty ? 0 : trips.trips.length,
          charges: options.empty ? 0 : charges.charges.length,
          latest_event_ts: new Date(now - 60_000).toISOString(),
          expected_vin: VIN,
        });
      case '/latest':
        return send(200, shift(latest, delta));
      case '/trips':
        return send(200, { vin: VIN, trips: options.empty ? [] : shift(trips.trips, delta).slice(0, limit) });
      case '/charges':
        return send(200, { vin: VIN, charges: options.empty ? [] : shift(charges.charges, delta).slice(0, limit) });
      case '/events': {
        const signal = url.searchParams.get('signal') ?? '';
        const body: EventsResponse = { vin: VIN, events: options.empty ? [] : generateEvents(signal, limit, now) };
        return send(200, body);
      }
      case '/stats':
        return send(200, { events: 12345, open_trips: 0, open_charges: 0 });
      default:
        return send(404, { error: 'not found' });
    }
  });
}

if (import.meta.main) {
  const port = Number(process.env.MOCK_PORT ?? 8797);
  const empty = process.env.MOCK_EMPTY === '1';
  createMockUpstream({ empty }).listen(port, '127.0.0.1', () => {
    process.stdout.write(`mock upstream on http://127.0.0.1:${port}${empty ? ' (empty)' : ''}\n`);
  });
}
