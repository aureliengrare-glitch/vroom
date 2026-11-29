import { describe, expect, it } from 'vitest';
import fixture from '../../src/mock/fixtures/latest.json' with { type: 'json' };
import { parseLatest } from '../../src/shared/signals.ts';
import type { LatestSignal } from '../../src/shared/upstream-types.ts';

describe('parseLatest', () => {
  it('parses the mock fixture into the expected LiveStatus', () => {
    const status = parseLatest(fixture.vin, fixture.latest as LatestSignal[]);

    expect(status.vin).toBe('5YJ3E1EA7KF000001');
    expect(status.batteryPercent?.value).toBe(77.6);
    expect(status.chargeLimitPercent?.value).toBe(80);
    expect(Math.round(status.rangeKm?.value ?? 0)).toBe(388);
    expect(Math.round(status.odometerKm?.value ?? 0)).toBe(11944);
    expect(status.gear?.value).toBe('P');
    expect(status.sentry?.value).toBe('Armed');
    expect(status.locked?.value).toBe(true);
    expect(status.location?.value).toEqual({ lat: 39.4699, lon: -0.3763 });
    expect(status.isCharging).toBe(false);
    expect(status.chargePowerKw).toBeNull();
    expect(status.chargeKind).toBeNull();
    expect(status.minutesToFull).toBeNull();
    expect(status.insideTempC?.value).toBe(17.5);
    expect(status.outsideTempC?.value).toBe(12);
    expect(status.speedKmh?.value).toBe(0);
    expect(status.firmware?.value).toBe('2024.44.25.3 a1b2c3d4e5f6');
    expect(status.destination).toEqual({ name: 'Work', location: { lat: 39.4821, lon: -0.3461 } });
    expect(status.minutesToArrival?.value).toBe(9);
    expect(status.distanceToArrivalKm?.value).toBeCloseTo(4.184, 3);
    expect(status.expectedArrivalPercent?.value).toBe(76);
    expect(status.trafficDelayMinutes?.value).toBe(2);
    expect(status.alerts).toEqual([]);
    expect(status.lastUpdate).toBe('2025-01-15T08:03:40Z');
  });

  it('treats invalid and cleared navigation signals as absent', () => {
    const at = '2025-01-15T08:05:00Z';
    const expectNoNavigation = (status: ReturnType<typeof parseLatest>) => {
      expect(status.destination).toBeNull();
      expect(status.minutesToArrival).toBeNull();
      expect(status.distanceToArrivalKm).toBeNull();
      expect(status.expectedArrivalPercent).toBeNull();
      expect(status.trafficDelayMinutes).toBeNull();
    };

    // The ingestor clears vehicle_latest (empty text, null number) once Tesla reports invalid.
    const cleared: LatestSignal[] = [
      { signal_name: 'DestinationName', value_text: '', value_num: null, updated_at: at },
      { signal_name: 'DestinationLocation', value_text: '', value_num: null, updated_at: at },
      { signal_name: 'MinutesToArrival', value_text: null, value_num: null, updated_at: at },
      { signal_name: 'MilesToArrival', value_text: null, value_num: null, updated_at: at },
      { signal_name: 'ExpectedEnergyPercentAtTripArrival', value_text: null, value_num: null, updated_at: at },
      { signal_name: 'RouteTrafficMinutesDelay', value_text: null, value_num: null, updated_at: at },
    ];
    expectNoNavigation(parseLatest('5YJ3E1EA7KF000001', cleared));

    // An ingestor without invalid handling keeps the raw marker as text; a blank name is no name.
    const rawInvalid: LatestSignal[] = [
      { signal_name: 'DestinationName', value_text: '{"invalid":true}', value_num: null, updated_at: at },
      { signal_name: 'DestinationLocation', value_text: '{"invalid":true}', value_num: null, updated_at: at },
      { signal_name: 'MinutesToArrival', value_text: '{"invalid":true}', value_num: null, updated_at: at },
      { signal_name: 'MilesToArrival', value_text: '   ', value_num: null, updated_at: at },
    ];
    expectNoNavigation(parseLatest('5YJ3E1EA7KF000001', rawInvalid));
  });

  it('reports the destination when only its name or only its coordinates are known', () => {
    const at = '2025-01-15T08:05:00Z';
    const nameOnly = parseLatest('5YJ3E1EA7KF000001', [
      { signal_name: 'DestinationName', value_text: 'Work', value_num: null, updated_at: at },
      { signal_name: 'DestinationLocation', value_text: '{not valid json', value_num: null, updated_at: at },
    ]);
    expect(nameOnly.destination).toEqual({ name: 'Work', location: null });

    const locationOnly = parseLatest('5YJ3E1EA7KF000001', [
      {
        signal_name: 'DestinationLocation',
        value_text: '{"latitude":39.4821,"longitude":-0.3461}',
        value_num: null,
        updated_at: at,
      },
    ]);
    expect(locationOnly.destination).toEqual({ name: null, location: { lat: 39.4821, lon: -0.3461 } });
  });

  it('falls back to BatteryLevel when Soc is absent', () => {
    const rows: LatestSignal[] = [
      { signal_name: 'BatteryLevel', value_text: null, value_num: 64, updated_at: '2025-01-15T08:00:00Z' },
    ];
    const status = parseLatest('5YJ3E1EA7KF000001', rows);
    expect(status.batteryPercent).toEqual({ value: 64, updatedAt: '2025-01-15T08:00:00Z' });
  });

  it('handles empty TimeToFullCharge, malformed Location JSON, and unknown signals', () => {
    const rows: LatestSignal[] = [
      { signal_name: 'TimeToFullCharge', value_text: '', value_num: null, updated_at: '2025-01-15T08:00:00Z' },
      { signal_name: 'Location', value_text: '{not valid json', value_num: null, updated_at: '2025-01-15T08:00:00Z' },
      { signal_name: 'UnknownSignal', value_text: 'foo', value_num: 42, updated_at: '2025-01-15T08:05:00Z' },
      {
        signal_name: 'alert:Vehicle',
        value_text: '["TirePressureLow"]',
        value_num: null,
        updated_at: '2025-01-15T08:01:00Z',
      },
      { signal_name: 'alert:Broken', value_text: 'not-json', value_num: null, updated_at: '2025-01-15T08:01:00Z' },
    ];
    const status = parseLatest('5YJ3E1EA7KF000001', rows);
    expect(status.minutesToFull).toBeNull();
    expect(status.location).toBeNull();
    expect(status.alerts).toEqual(['TirePressureLow']);
    expect(status.lastUpdate).toBe('2025-01-15T08:05:00Z');
  });

  it('returns all nulls and null lastUpdate for an empty latest array', () => {
    const status = parseLatest('5YJ3E1EA7KF000001', []);
    expect(status.batteryPercent).toBeNull();
    expect(status.rangeKm).toBeNull();
    expect(status.odometerKm).toBeNull();
    expect(status.gear).toBeNull();
    expect(status.sentry).toBeNull();
    expect(status.locked).toBeNull();
    expect(status.location).toBeNull();
    expect(status.destination).toBeNull();
    expect(status.minutesToArrival).toBeNull();
    expect(status.distanceToArrivalKm).toBeNull();
    expect(status.expectedArrivalPercent).toBeNull();
    expect(status.trafficDelayMinutes).toBeNull();
    expect(status.isCharging).toBe(false);
    expect(status.chargePowerKw).toBeNull();
    expect(status.chargeKind).toBeNull();
    expect(status.alerts).toEqual([]);
    expect(status.lastUpdate).toBeNull();
  });

  it('parses AC charging sample', () => {
    const rows: LatestSignal[] = [
      {
        signal_name: 'DetailedChargeState',
        value_text: 'DetailedChargeStateCharging',
        value_num: null,
        updated_at: '2025-01-15T10:00:00Z',
      },
      { signal_name: 'ACChargingPower', value_text: null, value_num: 11, updated_at: '2025-01-15T10:00:00Z' },
      { signal_name: 'DCChargingPower', value_text: null, value_num: 0, updated_at: '2025-01-15T10:00:00Z' },
      { signal_name: 'FastChargerPresent', value_text: 'False', value_num: null, updated_at: '2025-01-15T10:00:00Z' },
      { signal_name: 'TimeToFullCharge', value_text: null, value_num: 1.25, updated_at: '2025-01-15T10:00:00Z' },
    ];
    const status = parseLatest('5YJ3E1EA7KF000001', rows);
    expect(status.isCharging).toBe(true);
    expect(status.detailedChargeState?.value).toBe('Charging');
    expect(status.chargeKind).toBe('AC');
    expect(status.chargePowerKw?.value).toBe(11);
    expect(status.minutesToFull?.value).toBe(75);
  });

  it('parses DC charging sample', () => {
    const rows: LatestSignal[] = [
      { signal_name: 'ChargeState', value_text: 'Charging', value_num: null, updated_at: '2025-01-15T12:00:00Z' },
      { signal_name: 'ACChargingPower', value_text: null, value_num: 0, updated_at: '2025-01-15T12:00:00Z' },
      { signal_name: 'DCChargingPower', value_text: null, value_num: 148.5, updated_at: '2025-01-15T12:00:00Z' },
      { signal_name: 'FastChargerPresent', value_text: 'True', value_num: null, updated_at: '2025-01-15T12:00:00Z' },
      { signal_name: 'TimeToFullCharge', value_text: '0.5', value_num: null, updated_at: '2025-01-15T12:00:00Z' },
    ];
    const status = parseLatest('5YJ3E1EA7KF000001', rows);
    expect(status.isCharging).toBe(true);
    expect(status.chargeKind).toBe('DC');
    expect(status.chargePowerKw?.value).toBe(148.5);
    expect(status.minutesToFull?.value).toBe(30);
  });
});
