import { describe, expect, it } from 'vitest';
import { type AppSettings, DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import type { BatteryDay, Charge, TelemetryEvent, Trip } from '../../src/shared/upstream-types.ts';
import {
  batteryHealthSeries,
  kmPerDay,
  kmPerWeek,
  kwhPerWeek,
  madridIsoWeek,
  madridYmd,
  monthlyStats,
  socSeries,
} from '../../src/web/lib/aggregate.ts';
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

  it('computes monthly stats with efficiency, costs, overrides, and charging shares', () => {
    const now = Date.parse('2025-01-20T12:00:00Z');
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      currency: 'EUR',
      homeLat: 40.415,
      homeLon: -3.71,
      homeRadiusM: 150,
      homePricePerKwh: 0.15,
      superchargerPricePerKwh: 0.4,
      otherPricePerKwh: 0.5,
    };
    const trips: Trip[] = [
      { ...makeTrip('2025-01-10T08:00:00Z', 100), energy_used_kwh: 16, wh_per_km: 160 },
      { ...makeTrip('2025-01-12T08:00:00Z', 50), energy_used_kwh: 8, wh_per_km: 160 },
      { ...makeTrip('2024-12-15T08:00:00Z', 40), energy_used_kwh: 6.8, wh_per_km: 170 },
    ];
    const charges: Charge[] = [
      {
        ...makeCharge('2025-01-08T22:00:00Z', 40),
        id: 10,
        charger_class: 'ac',
        lat: 40.415,
        lon: -3.71,
      },
      {
        ...makeCharge('2025-01-14T15:00:00Z', 60),
        id: 11,
        charger_type: 'dc',
        charger_class: 'supercharger',
        lat: 40.453,
        lon: -3.69,
      },
    ];
    // Manual override on charge 11 (20.00 instead of 60 * 0.40 = 24.00)
    const months = monthlyStats(
      trips,
      charges,
      settings,
      [{ vin: '5YJ0000000M0CK000', chargeId: 11, cost: 20 }],
      6,
      now,
    );
    expect(months).toHaveLength(6);
    const jan = months[0];
    expect(jan?.key).toBe('2025-01');
    expect(jan?.distanceKm).toBe(150);
    expect(jan?.energyUsedKwh).toBe(24);
    expect(jan?.avgWhPerKm).toBe(160);
    expect(jan?.energyChargedKwh).toBe(100);
    expect(jan?.totalCost).toBe(26); // 40 * 0.15 (6) + 20 override
    expect(jan?.shares.home.kwh).toBe(40);
    expect(jan?.shares.home.pct).toBe(40);
    expect(jan?.shares.supercharger.kwh).toBe(60);
    expect(jan?.shares.supercharger.pct).toBe(60);

    const dec = months[1];
    expect(dec?.key).toBe('2024-12');
    expect(dec?.distanceKm).toBe(40);
    expect(dec?.avgWhPerKm).toBe(170);
  });

  it('builds chronological battery health series from /battery days', () => {
    const days: BatteryDay[] = [
      {
        ts: '2025-01-15T08:00:00Z',
        soc: 80,
        range_km: 390,
        rated_range_km: 408,
        range_at_100_km: 510,
        energy_remaining_kwh: 59,
        nominal_full_pack_kwh: 74.8,
        module_temp_min_c: 18,
        module_temp_max_c: 20,
        battery_heater_on: 0,
      },
      {
        ts: '2025-01-01T08:00:00Z',
        soc: 85,
        range_km: 420,
        rated_range_km: 438,
        range_at_100_km: 515.3,
        energy_remaining_kwh: 63,
        nominal_full_pack_kwh: 75.2,
        module_temp_min_c: 15,
        module_temp_max_c: 17,
        battery_heater_on: 0,
      },
    ];
    const series = batteryHealthSeries(days);
    expect(series.rangeAt100.map((p) => p.value)).toEqual([515.3, 510]);
    expect(series.nominalPack.map((p) => p.value)).toEqual([75.2, 74.8]);
  });
});
