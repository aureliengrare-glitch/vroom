import { describe, expect, it } from 'vitest';
import type { Charge, TelemetryEvent, Trip } from '../../src/shared/upstream-types.ts';
import { kmPerDay, kmPerWeek, kwhPerWeek, madridIsoWeek, madridYmd, socSeries } from '../../src/web/lib/aggregate.ts';
import { configureFormat } from '../../src/web/lib/format.ts';

function makeTrip(startedAt: string, distanceKm: number): Trip {
  return {
    id: 1,
    started_at: startedAt,
    ended_at: startedAt,
    start_lat: null,
    start_lon: null,
    end_lat: null,
    end_lon: null,
    start_odometer_km: null,
    end_odometer_km: null,
    distance_km: distanceKm,
    start_soc: 80,
    end_soc: 70,
    max_speed_kmh: 90,
    dest_name: null,
    dest_lat: null,
    dest_lon: null,
    status: 'closed',
  };
}

function makeCharge(startedAt: string, kwh: number): Charge {
  return {
    id: 1,
    started_at: startedAt,
    ended_at: startedAt,
    start_soc: 40,
    end_soc: 80,
    energy_added_kwh: kwh,
    max_power_kw: 11,
    charger_type: 'AC',
    lat: null,
    lon: null,
    status: 'closed',
  };
}

describe('aggregate (Europe/Madrid via configureFormat)', () => {
  // Keep the same calendar assertions as the original tests by pinning the zone.
  configureFormat({ locale: 'en-US', timeZone: 'Europe/Madrid' });

  it('assigns UTC timestamps near midnight to the Europe/Madrid local day and ISO week', () => {
    // 2025-01-12T23:30:00Z is Monday 2025-01-13 00:30 in Europe/Madrid (ISO week 2025-W03)
    expect(madridYmd(Date.parse('2025-01-12T23:30:00Z')).key).toBe('2025-01-13');
    expect(madridIsoWeek(Date.parse('2025-01-12T23:30:00Z'))).toEqual({ key: '2025-W03', label: 'W03' });
    // 2025-01-12T22:30:00Z is Sunday 2025-01-12 23:30 in Europe/Madrid (ISO week 2025-W02)
    expect(madridIsoWeek(Date.parse('2025-01-12T22:30:00Z'))).toEqual({ key: '2025-W02', label: 'W02' });
  });

  it('aggregates kmPerDay and kmPerWeek', () => {
    const now = Date.parse('2025-01-15T12:00:00Z');
    const trips = [
      makeTrip('2025-01-15T08:00:00Z', 12.4),
      makeTrip('2025-01-15T10:00:00Z', 7.6),
      makeTrip('2025-01-12T23:30:00Z', 15), // Madrid: 2025-01-13 (W03)
    ];

    const days = kmPerDay(trips, 14, now);
    expect(days).toHaveLength(14);
    expect(days.find((d) => d.key === '2025-01-15')?.value).toBe(20);
    expect(days.find((d) => d.key === '2025-01-13')?.value).toBe(15);

    const weeks = kmPerWeek(trips, 4, now);
    expect(weeks).toHaveLength(4);
    expect(weeks.find((w) => w.key === '2025-W03')?.value).toBe(35);
  });

  it('aggregates kwhPerWeek and sorts socSeries chronologically', () => {
    const now = Date.parse('2025-01-15T12:00:00Z');
    const charges = [makeCharge('2025-01-14T22:00:00Z', 24.5), makeCharge('2025-01-15T02:00:00Z', 10.5)];
    const weeks = kwhPerWeek(charges, 4, now);
    expect(weeks.find((w) => w.key === '2025-W03')?.value).toBe(35);

    const events: TelemetryEvent[] = [
      { ts: '2025-01-15T08:00:00Z', signal_name: 'Soc', value_text: null, value_num: 77 },
      { ts: '2025-01-15T07:00:00Z', signal_name: 'Soc', value_text: '79.5', value_num: null },
      { ts: '2025-01-15T06:00:00Z', signal_name: 'Soc', value_text: '', value_num: null },
    ];
    expect(socSeries(events)).toEqual([
      { ts: Date.parse('2025-01-15T07:00:00Z'), value: 79.5 },
      { ts: Date.parse('2025-01-15T08:00:00Z'), value: 77 },
    ]);
  });
});
