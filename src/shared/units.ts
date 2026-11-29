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

/**
 * Compares a firmware string ("2024.44.25.3 a1b2c3d4e5f6") with a minimum version ("2024.44.32")
 * on its numeric components. Null when either cannot be parsed, so callers can decide what to assume.
 */
export function firmwareAtLeast(version: string | null | undefined, min: string): boolean | null {
  const parse = (s: string): number[] | null => {
    const head = s.trim().split(/\s+/)[0];
    if (!head || !/^\d+(\.\d+)+/.test(head)) return null;
    const parts = head.split('.').map((p) => Number(p));
    return parts.every((p) => Number.isInteger(p)) ? parts : null;
  };
  const a = version ? parse(version) : null;
  const b = parse(min);
  if (!a || !b) return null;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}
