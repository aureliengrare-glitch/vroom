import { describe, expect, it } from 'vitest';
import { alertLabel, audienceRank, sortAlerts } from '../../src/shared/alerts.ts';
import {
  chargeCost,
  classifyCharge,
  computeChargeCost,
  haversineM,
  isAtHome,
  priceFor,
} from '../../src/shared/charging.ts';
import { type AppSettings, DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import type { Charge } from '../../src/shared/upstream-types.ts';

const VIN = '5YJ0000000M0CK000';
const SOL = { lat: 40.4167, lon: -3.7033 }; // Puerta del Sol, Madrid
const HOME = { lat: 40.415, lon: -3.71 };
/** About 55 m north of HOME. */
const NEAR_HOME = { lat: 40.4155, lon: -3.71 };

function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    homeLat: HOME.lat,
    homeLon: HOME.lon,
    homePricePerKwh: 0.16,
    superchargerPricePerKwh: 0.42,
    otherPricePerKwh: 0.5,
    ...patch,
  };
}

function charge(patch: Partial<Charge>): Charge {
  return {
    id: 1,
    started_at: '2025-01-15T22:00:00Z',
    ended_at: '2025-01-16T05:00:00Z',
    start_soc: 40,
    end_soc: 80,
    energy_added_kwh: 30,
    max_power_kw: 11,
    charger_type: 'ac',
    lat: HOME.lat,
    lon: HOME.lon,
    status: 'closed',
    charger_class: 'ac',
    ...patch,
  };
}

describe('charging classification', () => {
  it('measures great-circle distance (Puerta del Sol to Plaza Mayor is about 500 m)', () => {
    const d = haversineM(SOL.lat, SOL.lon, 40.4153, -3.7088);
    expect(d).toBeGreaterThan(400);
    expect(d).toBeLessThan(700);
    expect(haversineM(SOL.lat, SOL.lon, SOL.lat, SOL.lon)).toBe(0);
  });

  it('classifies supercharger and DC from telemetry, AC by distance to home', () => {
    expect(classifyCharge(charge({ charger_class: 'supercharger', lat: null, lon: null }), settings())).toBe(
      'supercharger',
    );
    expect(classifyCharge(charge({ charger_class: 'dc', lat: SOL.lat, lon: SOL.lon }), settings())).toBe('dc');
    expect(classifyCharge(charge({ charger_class: 'ac', lat: HOME.lat, lon: HOME.lon }), settings())).toBe('home');
    expect(classifyCharge(charge({ charger_class: 'ac', lat: SOL.lat, lon: SOL.lon }), settings())).toBe('ac_other');
    expect(classifyCharge(charge({ charger_class: 'ac', lat: NEAR_HOME.lat, lon: NEAR_HOME.lon }), settings())).toBe(
      'home',
    );
    expect(
      classifyCharge(
        charge({ charger_class: 'ac', lat: NEAR_HOME.lat, lon: NEAR_HOME.lon }),
        settings({ homeRadiusM: 10 }),
      ),
    ).toBe('ac_other');
  });

  it('falls back to the legacy charger_type text and to null without data', () => {
    const legacyDc = charge({ charger_type: 'DC' });
    const legacyAc = charge({ charger_type: 'AC', lat: HOME.lat, lon: HOME.lon });
    delete legacyDc.charger_class;
    delete legacyAc.charger_class;
    expect(classifyCharge(legacyDc, settings())).toBe('dc');
    expect(classifyCharge(legacyAc, settings())).toBe('home');
    expect(classifyCharge(charge({ charger_class: null, charger_type: null }), settings())).toBeNull();
    expect(classifyCharge(charge({ charger_class: 'ac', lat: null, lon: null }), settings())).toBe('ac_other');
  });

  it('isAtHome is false without a home location or without coordinates', () => {
    expect(isAtHome(HOME.lat, HOME.lon, settings({ homeLat: null, homeLon: null }))).toBe(false);
    expect(isAtHome(null, null, settings())).toBe(false);
    expect(isAtHome(HOME.lat, HOME.lon, settings())).toBe(true);
    expect(isAtHome(40.4167, -3.7033, settings({ homeRadiusM: 150 }))).toBe(false);
  });
});

describe('charging cost', () => {
  it('prices by class and rounds to cents', () => {
    expect(priceFor('home', settings())).toBe(0.16);
    expect(priceFor('supercharger', settings())).toBe(0.42);
    expect(priceFor('dc', settings())).toBe(0.5);
    expect(priceFor('ac_other', settings())).toBe(0.5);
    expect(computeChargeCost(30, 'home', settings())).toEqual({ amount: 4.8, currency: 'EUR' });
    expect(computeChargeCost(47.8, 'supercharger', settings())).toEqual({ amount: 20.08, currency: 'EUR' });
  });

  it('is null when the price is not set or the energy is unknown', () => {
    const noPrice = settings({ superchargerPricePerKwh: null });
    expect(computeChargeCost(47.8, 'supercharger', noPrice)).toBeNull();
    expect(computeChargeCost(null, 'home', settings())).toBeNull();
    expect(computeChargeCost(30, null, settings())).toBeNull();
  });

  it('a manual override wins over the computed price, by session id', () => {
    const c = charge({ id: 12 });
    expect(chargeCost(c, settings(), [{ vin: VIN, chargeId: 11, cost: 99 }])).toEqual({ amount: 4.8, currency: 'EUR' });
    expect(chargeCost(c, settings(), [{ vin: VIN, chargeId: 12, cost: 7.5 }])).toEqual({
      amount: 7.5,
      currency: 'EUR',
    });
    expect(chargeCost(charge({ id: 13, energy_added_kwh: null }), settings({ homePricePerKwh: null }), [])).toBeNull();
  });
});

describe('alerts', () => {
  it('maps known names, ECU-prefixed codes, and normalized variants across locales', () => {
    expect(alertLabel('TirePressureLow', 'en')).toBe('Low tire pressure');
    expect(alertLabel('ChargePortDoorOpen', 'en')).toBe('Charge port door open');
    expect(alertLabel('low_tire_pressure', 'en')).toBe('Low tire pressure');
    expect(alertLabel('low_tire_pressure', 'fr')).toBe('Pression des pneus basse');

    expect(alertLabel('VCSEC_a260_prsntPhoneKeyDisconnected', 'en')).toBe('Phone key disconnected');
    expect(alertLabel('VCSEC_a260_prsntPhoneKeyDisconnected', 'fr')).toBe('Clé téléphone déconnectée');
    expect(alertLabel('prsntPhoneKeyDisconnected', 'fr')).toBe('Clé téléphone déconnectée');
    expect(alertLabel('APP_w269_autopilotLimited', 'fr')).toBe('Autopilot limité');
    expect(alertLabel('APP_w304_lssCamBlockedStatus', 'fr')).toBe('Caméra bloquée');
    expect(alertLabel('APP_w264_lssFault', 'fr')).toBe('Anomalie du maintien de voie');
    expect(alertLabel('GTW_w396_alreadyInReverse', 'fr')).toBe('Déjà en marche arrière');
    expect(alertLabel('UI_a001_DriverDoorOpen', 'fr')).toBe('Porte conducteur ouverte');
    expect(alertLabel('DI_a191_brakeShiftReq', 'fr')).toBe('Appuyez sur le frein pour passer une vitesse');

    // Sibling suffixes with arbitrary ECU prefixes
    expect(alertLabel('UI_a002_PassengerDoorOpen', 'fr')).toBe('Porte passager ouverte');
    expect(alertLabel('UI_a005_FrontTrunkOpen', 'fr')).toBe('Coffre avant ouvert');
    expect(alertLabel('UI_a006_RearTrunkOpen', 'en')).toBe('Trunk open');
    expect(alertLabel('VCSEC_a261_PhoneKeyNotPresent', 'en')).toBe('Phone key not detected');
    expect(alertLabel('APP_w270_AutopilotUnavailable', 'fr')).toBe('Autopilot indisponible');
  });

  it('humanises only clean unknown names in English and falls back to generic otherwise', () => {
    expect(alertLabel('SomeNewAlertName', 'en')).toBe('Some new alert name');
    expect(alertLabel('SomeNewAlertName', 'fr')).toBe('La voiture a signalé une alerte.');

    for (const bad of [
      'XYZ_z999_prsntSomethingWeird',
      'VCSEC_a260_a260Fault',
      'BMS_f012_hvILFault',
      'APP_w999_lssSomething',
      'VCSEC_rawCode',
    ]) {
      const en = alertLabel(bad, 'en');
      const fr = alertLabel(bad, 'fr');
      expect(en).toBe('The car reported an alert.');
      expect(fr).toBe('La voiture a signalé une alerte.');
      for (const forbidden of ['XYZ', 'z999', 'prsnt', 'VCSEC', 'BMS', 'APP', 'a260', 'lss']) {
        expect(en).not.toContain(forbidden);
        expect(fr).not.toContain(forbidden);
      }
    }
  });

  it('ranks Customer first, then Service, ServiceFix, unknown', () => {
    expect(audienceRank(['Customer'])).toBe(0);
    expect(audienceRank(['Service', 'Customer'])).toBe(0);
    expect(audienceRank(['Service'])).toBe(1);
    expect(audienceRank(['ServiceFix'])).toBe(2);
    expect(audienceRank(null)).toBe(3);
  });

  it('sorts active before ended, customer first, newest first', () => {
    const sorted = sortAlerts([
      { audiences: ['Customer'], started_at: '2025-01-01T00:00:00Z', ended_at: '2025-01-01T01:00:00Z' },
      { audiences: ['Service'], started_at: '2025-01-05T00:00:00Z', ended_at: null },
      { audiences: ['Customer'], started_at: '2025-01-03T00:00:00Z', ended_at: null },
      { audiences: ['Customer'], started_at: '2025-01-04T00:00:00Z', ended_at: null },
    ]);
    expect(sorted.map((a) => a.started_at)).toEqual([
      '2025-01-04T00:00:00Z',
      '2025-01-03T00:00:00Z',
      '2025-01-05T00:00:00Z',
      '2025-01-01T00:00:00Z',
    ]);
  });
});
