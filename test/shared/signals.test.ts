import { describe, expect, it } from 'vitest';
import fixture from '../../src/mock/fixtures/latest.json' with { type: 'json' };
import { destinationLabel, isActiveNavigation, parseLatest } from '../../src/shared/signals.ts';
import type { LatestSignal } from '../../src/shared/upstream-types.ts';

const VIN = '5YJ0000000M0CK000';
const AT = '2025-01-15T08:05:00Z';

describe('parseLatest', () => {
  it('parses the mock fixture into the expected LiveStatus', () => {
    const status = parseLatest(fixture.vin, fixture.latest as LatestSignal[]);

    expect(status.vin).toBe('5YJ0000000M0CK000');
    expect(status.vehicleName?.value).toBe('Model Y');
    expect(status.batteryPercent?.value).toBe(77.6);
    expect(status.chargeLimitPercent?.value).toBe(80);
    expect(Math.round(status.rangeKm?.value ?? 0)).toBe(388);
    expect(Math.round(status.odometerKm?.value ?? 0)).toBe(11944);
    expect(status.gear?.value).toBe('P');
    expect(status.sentry?.value).toBe('Armed');
    expect(status.locked?.value).toBe(true);
    expect(status.security.secure).toBe(true);
    expect(status.location?.value).toEqual({ lat: 40.415, lon: -3.71 });
    expect(status.isCharging).toBe(false);
    expect(status.chargePowerKw).toBeNull();
    expect(status.chargeKind).toBeNull();
    expect(status.minutesToFull).toBeNull();
    expect(status.insideTempC?.value).toBe(21.5);
    expect(status.outsideTempC?.value).toBe(12);
    expect(status.speedKmh?.value).toBe(0);
    expect(status.firmware?.value).toBe('2026.32.1.1 a1b2c3d4e5f6');
    expect(status.destination).toBeNull();
    expect(status.minutesToArrival).toBeNull();
    expect(status.distanceToArrivalKm).toBeNull();
    expect(status.expectedArrivalPercent).toBeNull();
    expect(status.trafficDelayMinutes).toBeNull();
    expect(status.tires.pressures.rl?.value).toBe(2.35);
    expect(status.tires.softWarnings?.value.rl).toBe(true);
    expect(status.software.updateAvailable?.value).toBe(true);
    expect(status.software.updateVersion?.value).toBe('2026.36.2');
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

  it('strips the ChargeState enum prefix as streamed by fleet-telemetry ("ChargeStateCharging")', () => {
    const status = parseLatest(VIN, [
      { signal_name: 'ChargeState', value_text: 'ChargeStateCharging', value_num: null, updated_at: AT },
      { signal_name: 'ACChargingPower', value_text: null, value_num: 7.4, updated_at: AT },
    ]);
    expect(status.chargeState?.value).toBe('Charging');
    expect(status.isCharging).toBe(true);
    expect(status.chargeKind).toBe('AC');
  });

  it('reads the car nickname, tire pressures and per-corner warnings', () => {
    const status = parseLatest(VIN, [
      { signal_name: 'VehicleName', value_text: 'Model Y', value_num: null, updated_at: AT },
      { signal_name: 'TpmsPressureFl', value_text: null, value_num: 2.7, updated_at: AT },
      { signal_name: 'TpmsPressureFr', value_text: null, value_num: 2.7, updated_at: AT },
      { signal_name: 'TpmsPressureRl', value_text: null, value_num: 2.4, updated_at: AT },
      { signal_name: 'TpmsPressureRr', value_text: null, value_num: 2.7, updated_at: AT },
      { signal_name: 'TpmsSoftWarnings', value_text: '{"rear_left":true}', value_num: null, updated_at: AT },
      { signal_name: 'TpmsHardWarnings', value_text: '{}', value_num: null, updated_at: AT },
    ]);
    expect(status.vehicleName?.value).toBe('Model Y');
    expect(status.tires.pressures.fl?.value).toBe(2.7);
    expect(status.tires.pressures.rl?.value).toBe(2.4);
    expect(status.tires.softWarnings?.value).toEqual({ fl: false, fr: false, rl: true, rr: false });
    expect(status.tires.hardWarnings?.value).toEqual({ fl: false, fr: false, rl: false, rr: false });
  });

  it('reports a secure car only when lock, all doors and all four windows are known and closed', () => {
    const secure = parseLatest(VIN, [
      { signal_name: 'Locked', value_text: 'True', value_num: null, updated_at: AT },
      {
        signal_name: 'DoorState',
        value_text:
          '{"DriverFront":false,"DriverRear":false,"PassengerFront":false,"PassengerRear":false,"TrunkFront":false,"TrunkRear":false}',
        value_num: null,
        updated_at: AT,
      },
      { signal_name: 'FdWindow', value_text: 'WindowStateClosed', value_num: null, updated_at: AT },
      { signal_name: 'FpWindow', value_text: 'WindowStateClosed', value_num: null, updated_at: AT },
      { signal_name: 'RdWindow', value_text: 'WindowStateClosed', value_num: null, updated_at: AT },
      { signal_name: 'RpWindow', value_text: 'WindowStateClosed', value_num: null, updated_at: AT },
      { signal_name: 'SentryMode', value_text: 'SentryModeStateArmed', value_num: null, updated_at: AT },
      { signal_name: 'ChargePortDoorOpen', value_text: 'False', value_num: null, updated_at: AT },
    ]);
    expect(secure.security.secure).toBe(true);
    expect(secure.security.issues).toEqual([]);
    expect(secure.security.missing).toEqual([]);
    expect(secure.security.sentry?.value).toBe('Armed');
    expect(secure.security.chargePortOpen?.value).toBe(false);
    expect(secure.locked?.value).toBe(true);
    expect(secure.sentry?.value).toBe('Armed');

    const oneWindow = parseLatest(VIN, [
      { signal_name: 'Locked', value_text: 'True', value_num: null, updated_at: AT },
      {
        signal_name: 'DoorState',
        value_text:
          '{"DriverFront":false,"DriverRear":true,"PassengerFront":false,"PassengerRear":false,"TrunkFront":true,"TrunkRear":false}',
        value_num: null,
        updated_at: AT,
      },
      { signal_name: 'FdWindow', value_text: 'WindowStateClosed', value_num: null, updated_at: AT },
      { signal_name: 'FpWindow', value_text: 'WindowStatePartiallyOpen', value_num: null, updated_at: AT },
      { signal_name: 'RdWindow', value_text: 'WindowStateOpened', value_num: null, updated_at: AT },
      { signal_name: 'RpWindow', value_text: 'WindowStateClosed', value_num: null, updated_at: AT },
      { signal_name: 'Locked', value_text: 'False', value_num: null, updated_at: AT },
    ]);
    expect(oneWindow.security.secure).toBe(false);
    expect(oneWindow.security.issues).toEqual([
      'car.issue.unlocked',
      'car.issue.driverRearOpen',
      'car.issue.frunkOpen',
      'car.issue.windowFpPartly',
      'car.issue.windowRdOpen',
    ]);
    expect(oneWindow.security.doors?.value.trunk).toBe(false);
  });

  it('never claims secure without data: missing lock, doors or windows are listed', () => {
    const none = parseLatest(VIN, []);
    expect(none.security.secure).toBeNull();
    expect(none.security.missing).toEqual([
      'car.missing.lockState',
      'car.missing.doors',
      'car.missing.windowFd',
      'car.missing.windowFp',
      'car.missing.windowRd',
      'car.missing.windowRp',
    ]);
    expect(none.tires.pressures.fl).toBeNull();
    expect(none.tires.softWarnings).toBeNull();

    const noWindows = parseLatest(VIN, [
      { signal_name: 'Locked', value_text: 'True', value_num: null, updated_at: AT },
      { signal_name: 'DoorState', value_text: '{"DriverFront":false}', value_num: null, updated_at: AT },
    ]);
    expect(noWindows.security.secure).toBeNull();
    expect(noWindows.security.doors).toBeNull();
    expect(noWindows.security.missing).toContain('car.missing.doors');
  });

  it('swaps passenger-front and driver-rear doors on firmware older than 2024.44.32', () => {
    const doors =
      '{"DriverFront":false,"DriverRear":true,"PassengerFront":false,"PassengerRear":false,"TrunkFront":false,"TrunkRear":false}';
    const rows = (version: string): LatestSignal[] => [
      { signal_name: 'DoorState', value_text: doors, value_num: null, updated_at: AT },
      { signal_name: 'Version', value_text: version, value_num: null, updated_at: AT },
    ];
    const old = parseLatest(VIN, rows('2024.8.0'));
    expect(old.security.doors?.value.driverRear).toBe(false);
    expect(old.security.doors?.value.passengerFront).toBe(true);
    expect(old.security.issues).toEqual(['car.issue.passengerDoorOpen']);
    const fixed = parseLatest(VIN, rows('2024.45.25.3'));
    expect(fixed.security.doors?.value.driverRear).toBe(true);
    expect(fixed.security.issues).toEqual(['car.issue.driverRearOpen']);
    // Unknown firmware: trust the current layout.
    expect(parseLatest(VIN, rows('')).security.doors?.value.driverRear).toBe(true);
  });

  it('decodes climate, battery, charging details and software update signals', () => {
    const status = parseLatest(VIN, [
      { signal_name: 'InsideTemp', value_text: null, value_num: 21.5, updated_at: AT },
      { signal_name: 'OutsideTemp', value_text: null, value_num: 9, updated_at: AT },
      { signal_name: 'HvacPower', value_text: 'HvacPowerStateOff', value_num: null, updated_at: AT },
      { signal_name: 'HvacACEnabled', value_text: 'False', value_num: null, updated_at: AT },
      { signal_name: 'ClimateKeeperMode', value_text: 'ClimateKeeperModeStateDog', value_num: null, updated_at: AT },
      {
        signal_name: 'CabinOverheatProtectionMode',
        value_text: 'CabinOverheatProtectionModeStateOn',
        value_num: null,
        updated_at: AT,
      },
      { signal_name: 'DefrostMode', value_text: 'DefrostModeStateOff', value_num: null, updated_at: AT },
      { signal_name: 'Soc', value_text: null, value_num: 78, updated_at: AT },
      { signal_name: 'EstBatteryRange', value_text: null, value_num: 241.3, updated_at: AT },
      { signal_name: 'RatedRange', value_text: null, value_num: 260, updated_at: AT },
      { signal_name: 'EnergyRemaining', value_text: null, value_num: 52.3, updated_at: AT },
      { signal_name: 'NominalFullPackEnergyKwh', value_text: null, value_num: 75, updated_at: AT },
      { signal_name: 'ModuleTempMin', value_text: null, value_num: 17.5, updated_at: AT },
      { signal_name: 'ModuleTempMax', value_text: null, value_num: 19.25, updated_at: AT },
      { signal_name: 'BatteryHeaterOn', value_text: 'False', value_num: null, updated_at: AT },
      { signal_name: 'Version', value_text: '2026.32.1', value_num: null, updated_at: AT },
      { signal_name: 'SoftwareUpdateAvailable', value_text: 'True', value_num: null, updated_at: AT },
      { signal_name: 'SoftwareUpdateVersion', value_text: '2026.36.1', value_num: null, updated_at: AT },
      { signal_name: 'SoftwareUpdateInProgress', value_text: 'False', value_num: null, updated_at: AT },
      { signal_name: 'SoftwareUpdateDownloadPercentComplete', value_text: null, value_num: 100, updated_at: AT },
      { signal_name: 'SoftwareUpdateInstallationPercentComplete', value_text: null, value_num: 0, updated_at: AT },
      {
        signal_name: 'SoftwareUpdateScheduledStartTime',
        value_text: '2026-11-30T02:00:00Z',
        value_num: null,
        updated_at: AT,
      },
      { signal_name: 'SoftwareUpdateExpectedDurationMinutes', value_text: null, value_num: 28, updated_at: AT },
      { signal_name: 'ChargerVoltage', value_text: null, value_num: 231.2, updated_at: AT },
      { signal_name: 'ChargeAmps', value_text: null, value_num: 16, updated_at: AT },
      { signal_name: 'ChargerPhases', value_text: null, value_num: 3, updated_at: AT },
      { signal_name: 'PackVoltage', value_text: null, value_num: 372.5, updated_at: AT },
      { signal_name: 'PackCurrent', value_text: null, value_num: -3.1, updated_at: AT },
      { signal_name: 'FastChargerType', value_text: 'FastChargerCombo', value_num: null, updated_at: AT },
      { signal_name: 'ChargingCableType', value_text: 'CableTypeIEC', value_num: null, updated_at: AT },
      { signal_name: 'EstimatedHoursToChargeTermination', value_text: null, value_num: 2.5, updated_at: AT },
    ]);
    expect(status.climate.insideTempC?.value).toBe(21.5);
    expect(status.climate.hvacPower?.value).toBe('Off');
    expect(status.climate.acEnabled?.value).toBe(false);
    expect(status.climate.keeper?.value).toBe('Dog');
    expect(status.climate.cabinOverheatProtection?.value).toBe('On');
    expect(status.climate.defrost?.value).toBe('Off');
    expect(status.battery.percent?.value).toBe(78);
    expect(status.battery.ratedRangeKm?.value).toBeCloseTo(418.43, 2);
    expect(status.battery.energyRemainingKwh?.value).toBe(52.3);
    expect(status.battery.nominalFullPackKwh?.value).toBe(75);
    expect(status.battery.heaterOn?.value).toBe(false);
    expect(status.battery.moduleTempMinC?.value).toBe(17.5);
    expect(status.software.version?.value).toBe('2026.32.1');
    expect(status.software.updateAvailable?.value).toBe(true);
    expect(status.software.updateVersion?.value).toBe('2026.36.1');
    expect(status.software.updateInProgress?.value).toBe(false);
    expect(status.software.downloadPercent?.value).toBe(100);
    expect(status.software.scheduledStart?.value).toBe('2026-11-30T02:00:00Z');
    expect(status.software.expectedDurationMinutes?.value).toBe(28);
    expect(status.charging.chargerVoltageV?.value).toBe(231.2);
    expect(status.charging.chargeAmps?.value).toBe(16);
    expect(status.charging.phases?.value).toBe(3);
    expect(status.charging.packVoltageV?.value).toBe(372.5);
    expect(status.charging.packCurrentA?.value).toBe(-3.1);
    expect(status.charging.fastChargerType?.value).toBe('Combo');
    expect(status.charging.cableType?.value).toBe('IEC');
    expect(status.charging.minutesToFull?.value).toBe(150);
    expect(status.charging.powerKw).toBeNull(); // not charging
  });

  it('treats unknown enum values and malformed JSON as absent', () => {
    const status = parseLatest(VIN, [
      { signal_name: 'DoorState', value_text: '{not json', value_num: null, updated_at: AT },
      { signal_name: 'FdWindow', value_text: 'WindowStateSomethingNew', value_num: null, updated_at: AT },
      { signal_name: 'HvacPower', value_text: '{"invalid":true}', value_num: null, updated_at: AT },
      { signal_name: 'TpmsSoftWarnings', value_text: '[]', value_num: null, updated_at: AT },
      { signal_name: 'TpmsPressureFl', value_text: '', value_num: null, updated_at: AT },
    ]);
    expect(status.security.doors).toBeNull();
    expect(status.security.windows.fd).toBeNull();
    expect(status.climate.hvacPower).toBeNull();
    expect(status.tires.softWarnings).toBeNull();
    expect(status.tires.pressures.fl).toBeNull();
  });
});

describe('isActiveNavigation', () => {
  const DEST_LOC = '{"latitude":40.4153,"longitude":-3.7088}';
  const CAR_LOC = '{"latitude":40.415,"longitude":-3.71}';

  it('hides the phantom parked case with leftover DestinationLocation and arrival energy', () => {
    const status = parseLatest(VIN, [
      { signal_name: 'Gear', value_text: 'ShiftStateP', value_num: null, updated_at: AT },
      { signal_name: 'VehicleSpeed', value_text: null, value_num: 0, updated_at: AT },
      { signal_name: 'Location', value_text: CAR_LOC, value_num: null, updated_at: AT },
      { signal_name: 'DestinationLocation', value_text: CAR_LOC, value_num: null, updated_at: AT },
      { signal_name: 'DestinationName', value_text: '', value_num: null, updated_at: AT },
      { signal_name: 'MinutesToArrival', value_text: '', value_num: null, updated_at: AT },
      { signal_name: 'MilesToArrival', value_text: '', value_num: null, updated_at: AT },
      { signal_name: 'ExpectedEnergyPercentAtTripArrival', value_text: null, value_num: 39, updated_at: AT },
      { signal_name: 'RouteTrafficMinutesDelay', value_text: null, value_num: 0, updated_at: AT },
    ]);

    // Raw parsed fields remain inspectable, but the route is not active.
    expect(status.destination).toEqual({ name: null, location: { lat: 40.415, lon: -3.71 } });
    expect(status.expectedArrivalPercent?.value).toBe(39);
    expect(isActiveNavigation(status)).toBe(false);
  });

  it('returns true while driving in D, R, or N with a destination and positive ETA or distance', () => {
    const withMinutes = parseLatest(VIN, [
      { signal_name: 'Gear', value_text: 'ShiftStateD', value_num: null, updated_at: AT },
      { signal_name: 'DestinationName', value_text: 'Plaza Mayor', value_num: null, updated_at: AT },
      { signal_name: 'MinutesToArrival', value_text: null, value_num: 9, updated_at: AT },
    ]);
    expect(isActiveNavigation(withMinutes)).toBe(true);

    const withDistanceOnly = parseLatest(VIN, [
      { signal_name: 'Gear', value_text: 'ShiftStateD', value_num: null, updated_at: AT },
      { signal_name: 'DestinationLocation', value_text: DEST_LOC, value_num: null, updated_at: AT },
      { signal_name: 'MilesToArrival', value_text: null, value_num: 2.6, updated_at: AT },
    ]);
    expect(isActiveNavigation(withDistanceOnly)).toBe(true);

    for (const gear of ['ShiftStateR', 'ShiftStateN']) {
      const status = parseLatest(VIN, [
        { signal_name: 'Gear', value_text: gear, value_num: null, updated_at: AT },
        { signal_name: 'DestinationName', value_text: 'Work', value_num: null, updated_at: AT },
        { signal_name: 'MinutesToArrival', value_text: null, value_num: 12, updated_at: AT },
      ]);
      expect(isActiveNavigation(status)).toBe(true);
    }
  });

  it('returns false while driving when ETA and distance are missing or non-positive', () => {
    const noEtaOrDistance = parseLatest(VIN, [
      { signal_name: 'Gear', value_text: 'ShiftStateD', value_num: null, updated_at: AT },
      { signal_name: 'DestinationName', value_text: 'Work', value_num: null, updated_at: AT },
      { signal_name: 'ExpectedEnergyPercentAtTripArrival', value_text: null, value_num: 55, updated_at: AT },
      { signal_name: 'RouteTrafficMinutesDelay', value_text: null, value_num: 4, updated_at: AT },
    ]);
    expect(isActiveNavigation(noEtaOrDistance)).toBe(false);

    const zeroEtaAndDistance = parseLatest(VIN, [
      { signal_name: 'Gear', value_text: 'ShiftStateD', value_num: null, updated_at: AT },
      { signal_name: 'DestinationLocation', value_text: DEST_LOC, value_num: null, updated_at: AT },
      { signal_name: 'MinutesToArrival', value_text: null, value_num: 0, updated_at: AT },
      { signal_name: 'MilesToArrival', value_text: null, value_num: 0, updated_at: AT },
    ]);
    expect(isActiveNavigation(zeroEtaAndDistance)).toBe(false);
  });

  it('returns false when parked or gear is missing even if ETA and distance are present', () => {
    const parkedAutoNav = parseLatest(VIN, [
      { signal_name: 'Gear', value_text: 'ShiftStateP', value_num: null, updated_at: AT },
      { signal_name: 'DestinationName', value_text: 'Work', value_num: null, updated_at: AT },
      { signal_name: 'DestinationLocation', value_text: DEST_LOC, value_num: null, updated_at: AT },
      { signal_name: 'MinutesToArrival', value_text: null, value_num: 18, updated_at: AT },
      { signal_name: 'MilesToArrival', value_text: null, value_num: 7.5, updated_at: AT },
    ]);
    expect(isActiveNavigation(parkedAutoNav)).toBe(false);

    const missingGear = parseLatest(VIN, [
      { signal_name: 'DestinationName', value_text: 'Work', value_num: null, updated_at: AT },
      { signal_name: 'MinutesToArrival', value_text: null, value_num: 18, updated_at: AT },
      { signal_name: 'MilesToArrival', value_text: null, value_num: 7.5, updated_at: AT },
    ]);
    expect(isActiveNavigation(missingGear)).toBe(false);
  });

  it('returns false when destination is absent even while driving with ETA', () => {
    const noDestination = parseLatest(VIN, [
      { signal_name: 'Gear', value_text: 'ShiftStateD', value_num: null, updated_at: AT },
      { signal_name: 'MinutesToArrival', value_text: null, value_num: 10, updated_at: AT },
      { signal_name: 'MilesToArrival', value_text: null, value_num: 4, updated_at: AT },
    ]);
    expect(isActiveNavigation(noDestination)).toBe(false);
  });
});

describe('destinationLabel', () => {
  it('uses DestinationName when present and non-empty', () => {
    expect(destinationLabel({ name: 'Plaza Mayor', location: { lat: 40.4153, lon: -3.7088 } })).toBe('Plaza Mayor');
    expect(destinationLabel({ name: 'Work', location: null })).toBe('Work');
  });

  it('falls back to a generic label and never exposes raw coordinates', () => {
    const fromCoordsOnly = destinationLabel({ name: null, location: { lat: 40.4153, lon: -3.7088 } });
    expect(fromCoordsOnly).toBe('Destination');
    expect(fromCoordsOnly).not.toMatch(/40\.4153|-3\.7088|\d+\.\d+/);

    expect(destinationLabel({ name: '   ', location: { lat: 40.4153, lon: -3.7088 } })).toBe('Destination');
    expect(destinationLabel(null)).toBe('Destination');
  });
});
