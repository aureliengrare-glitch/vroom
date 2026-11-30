/**
 * Charging session classification and cost. The ingestor derives a telemetry-only class
 * (supercharger | dc | ac); splitting "ac" into home / other depends on the owner's home
 * location, a dashboard setting, so it is done here on read. Cost = energy added x the price of
 * the class; a per-session manual override wins when present.
 */

import { type MessageKey, t } from './i18n/runtime.ts';
import type { AppSettings, ChargeCostOverride } from './settings.ts';
import type { Charge } from './upstream-types.ts';

export type ChargerClass = 'supercharger' | 'dc' | 'home' | 'ac_other';

const CHARGER_CLASS_KEYS: Record<ChargerClass, MessageKey> = {
  supercharger: 'charging.supercharger',
  dc: 'charging.dcFast',
  home: 'charging.home',
  ac_other: 'charging.acOther',
};

export function chargerClassLabel(cls: ChargerClass): string {
  return t(CHARGER_CLASS_KEYS[cls]);
}

export const CHARGER_CLASS_LABEL: Record<ChargerClass, string> = {
  supercharger: 'Supercharger',
  dc: 'DC fast',
  home: 'Home',
  ac_other: 'AC',
};

/** Classes in the order the monthly share is shown. */
export const CHARGER_CLASSES: readonly ChargerClass[] = ['home', 'supercharger', 'dc', 'ac_other'];

const EARTH_RADIUS_M = 6_371_000;

/** Great-circle distance in metres (haversine). */
export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function hasHome(settings: AppSettings): boolean {
  return settings.homeLat !== null && settings.homeLon !== null;
}

/** True when the point lies within homeRadiusM of the home location. False when home is unset. */
export function isAtHome(
  lat: number | null | undefined,
  lon: number | null | undefined,
  settings: AppSettings,
): boolean {
  const { homeLat, homeLon } = settings;
  if (homeLat === null || homeLon === null) return false;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return false;
  }
  return haversineM(lat, lon, homeLat, homeLon) <= settings.homeRadiusM;
}

/** Display class of a session; null when the ingestor gave none (older ingestor or open session). */
export function classifyCharge(
  charge: Pick<Charge, 'charger_class' | 'charger_type' | 'lat' | 'lon'>,
  settings: AppSettings,
): ChargerClass | null {
  const raw = charge.charger_class ?? charge.charger_type?.toLowerCase() ?? null;
  if (raw === 'supercharger') return 'supercharger';
  if (raw === 'dc') return 'dc';
  if (raw === 'ac') return isAtHome(charge.lat, charge.lon, settings) ? 'home' : 'ac_other';
  return null;
}

export function priceFor(cls: ChargerClass, settings: AppSettings): number | null {
  switch (cls) {
    case 'home':
      return settings.homePricePerKwh;
    case 'supercharger':
      return settings.superchargerPricePerKwh;
    case 'dc':
    case 'ac_other':
      return settings.otherPricePerKwh;
  }
}

export interface CostResult {
  amount: number;
  currency: string;
}

/** Price x energy for a session, or null when the energy or the class price is unknown. */
export function computeChargeCost(
  energyKwh: number | null | undefined,
  cls: ChargerClass | null,
  settings: AppSettings,
): CostResult | null {
  const price = cls ? priceFor(cls, settings) : null;
  if (price === null || typeof energyKwh !== 'number' || !Number.isFinite(energyKwh)) return null;
  return { amount: Math.round(energyKwh * price * 100) / 100, currency: settings.currency };
}

export type ChargeForCost = Pick<Charge, 'id' | 'energy_added_kwh' | 'charger_class' | 'charger_type' | 'lat' | 'lon'>;

/** Cost shown for a session: the manual override when present, else the computed price. */
export function chargeCost(
  charge: ChargeForCost,
  settings: AppSettings,
  overrides: readonly ChargeCostOverride[],
): CostResult | null {
  const override = overrides.find((o) => o.chargeId === charge.id);
  if (override) return { amount: override.cost, currency: settings.currency };
  return computeChargeCost(charge.energy_added_kwh, classifyCharge(charge, settings), settings);
}
