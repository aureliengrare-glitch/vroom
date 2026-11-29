/**
 * Unit conversions. Tesla telemetry reports distances in miles and speed in mph
 * regardless of the car's display settings; the UI shows metric only.
 *
 * All helpers propagate null/undefined/NaN as null so callers can render "—".
 */

export const KM_PER_MILE = 1.609344;

type MaybeNumber = number | null | undefined;

function finite(value: MaybeNumber): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function milesToKm(miles: MaybeNumber): number | null {
  return finite(miles) ? miles * KM_PER_MILE : null;
}

export function mphToKmh(mph: MaybeNumber): number | null {
  return finite(mph) ? mph * KM_PER_MILE : null;
}

/** TimeToFullCharge is reported in (fractional) hours. */
export function hoursToMinutes(hours: MaybeNumber): number | null {
  return finite(hours) ? Math.round(hours * 60) : null;
}

/** Parse a numeric value that may arrive as value_num or as a value_text string ("", "12.5"). */
export function toNumber(valueNum: MaybeNumber, valueText?: string | null): number | null {
  if (finite(valueNum)) return valueNum;
  if (typeof valueText === 'string' && valueText.trim() !== '') {
    const n = Number(valueText);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
