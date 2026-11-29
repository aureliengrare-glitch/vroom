import { type ChargeCostRequest, CURRENCY_PATTERN, type SettingsPatch } from '../../shared/settings.ts';
import { VIN_PATTERN } from '../proxy/routes.ts';

/**
 * Hand-written validation of the two write bodies (no schema library in the repo). Every check
 * is a range or shape the UI can produce; anything else is a 400 and nothing is stored.
 */

export type SettingsValidation = { ok: true; patch: SettingsPatch } | { ok: false; reason: string };
export type ChargeCostValidation = { ok: true; request: ChargeCostRequest } | { ok: false; reason: string };

const PRICE_MAX = 10; // per kWh
const RADIUS_MIN = 10;
const RADIUS_MAX = 10_000;
const TIRE_MIN = 1.0;
const TIRE_MAX = 5.0; // bar
const COST_MAX = 100_000;

const KEYS = new Set<string>([
  'currency',
  'homePricePerKwh',
  'superchargerPricePerKwh',
  'otherPricePerKwh',
  'homeLat',
  'homeLon',
  'homeRadiusM',
  'tireLowPressureBar',
  'haptics',
]);

function isRecord(body: unknown): body is Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body);
}

function optionalNumber(value: unknown, min: number, max: number): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return undefined;
  return value;
}

export function validateSettingsPatch(body: unknown): SettingsValidation {
  if (!isRecord(body)) return { ok: false, reason: 'body must be a JSON object' };
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (!KEYS.has(key)) return { ok: false, reason: `unknown setting: ${key}` };
    switch (key) {
      case 'currency': {
        if (typeof value !== 'string' || !CURRENCY_PATTERN.test(value)) {
          return { ok: false, reason: 'currency must be a 3-letter code' };
        }
        patch.currency = value;
        break;
      }
      case 'homePricePerKwh':
      case 'superchargerPricePerKwh':
      case 'otherPricePerKwh': {
        const price = optionalNumber(value, 0, PRICE_MAX);
        if (price === undefined) return { ok: false, reason: `${key} must be null or a number in [0, ${PRICE_MAX}]` };
        patch[key] = price;
        break;
      }
      case 'homeLat':
      case 'homeLon': {
        const coord = optionalNumber(value, key === 'homeLat' ? -90 : -180, key === 'homeLat' ? 90 : 180);
        if (coord === undefined) return { ok: false, reason: `${key} is out of range` };
        patch[key] = coord;
        break;
      }
      case 'homeRadiusM': {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < RADIUS_MIN || value > RADIUS_MAX) {
          return { ok: false, reason: `homeRadiusM must be an integer in [${RADIUS_MIN}, ${RADIUS_MAX}]` };
        }
        patch.homeRadiusM = value;
        break;
      }
      case 'tireLowPressureBar': {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < TIRE_MIN || value > TIRE_MAX) {
          return { ok: false, reason: `tireLowPressureBar must be a number in [${TIRE_MIN}, ${TIRE_MAX}]` };
        }
        patch.tireLowPressureBar = value;
        break;
      }
      case 'haptics': {
        if (typeof value !== 'boolean') return { ok: false, reason: 'haptics must be a boolean' };
        patch.haptics = value;
        break;
      }
    }
  }
  // Home coordinates only make sense as a pair.
  if ('homeLat' in patch !== 'homeLon' in patch) {
    return { ok: false, reason: 'homeLat and homeLon must be set together' };
  }
  if ((patch.homeLat === null) !== (patch.homeLon === null)) {
    return { ok: false, reason: 'homeLat and homeLon must both be set or both be null' };
  }
  return { ok: true, patch };
}

export function validateChargeCost(body: unknown): ChargeCostValidation {
  if (!isRecord(body)) return { ok: false, reason: 'body must be a JSON object' };
  for (const key of Object.keys(body)) {
    if (!['vin', 'chargeId', 'cost'].includes(key)) return { ok: false, reason: `unknown field: ${key}` };
  }
  const { vin, chargeId, cost } = body;
  if (typeof vin !== 'string' || !VIN_PATTERN.test(vin)) return { ok: false, reason: 'invalid vin' };
  if (typeof chargeId !== 'number' || !Number.isInteger(chargeId) || chargeId < 1) {
    return { ok: false, reason: 'chargeId must be a positive integer' };
  }
  if (cost !== null && (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0 || cost > COST_MAX)) {
    return { ok: false, reason: `cost must be null or a number in [0, ${COST_MAX}]` };
  }
  return { ok: true, request: { vin, chargeId, cost } };
}
