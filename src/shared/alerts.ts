/**
 * Vehicle alerts (Fleet Telemetry `alerts` record type). Tesla streams raw names; obvious ones get
 * a friendly label, everything else is humanised from the camel-case name.
 */

import type { LocaleId } from './i18n/locales.ts';
import { getActiveLocale, type MessageKey, t } from './i18n/runtime.ts';

const ALERT_KEYS: Record<string, MessageKey> = {
  TirePressureLow: 'alerts.TirePressureLow',
  LowTirePressure: 'alerts.LowTirePressure',
  TirePressureSoftWarning: 'alerts.TirePressureSoftWarning',
  TirePressureHardWarning: 'alerts.TirePressureHardWarning',
  ChargePortDoorOpen: 'alerts.ChargePortDoorOpen',
  BatteryHeaterOn: 'alerts.BatteryHeaterOn',
  CabinOverheatProtection: 'alerts.CabinOverheatProtection',
  SoftwareUpdateAvailable: 'alerts.SoftwareUpdateAvailable',
  LowBattery: 'alerts.LowBattery',
  LowCharge: 'alerts.LowCharge',
};

export function alertLabel(name: string, locale: LocaleId = getActiveLocale()): string {
  const key = ALERT_KEYS[name];
  if (key) return t(key, undefined, locale);
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w.toLowerCase()));
  return words.join(' ');
}

export type AudienceRank = 0 | 1 | 2 | 3;

/** Customer alerts first, then service, then service-fix; unknown audiences last. */
export function audienceRank(audiences: readonly string[] | null): AudienceRank {
  const list = audiences ?? [];
  if (list.some((a) => a.toLowerCase() === 'customer')) return 0;
  if (list.some((a) => a.toLowerCase() === 'service')) return 1;
  if (list.some((a) => a.toLowerCase().replace(/[^a-z]/g, '') === 'servicefix')) return 2;
  return 3;
}

/** Sorted for display: active before ended, customer first, then newest first. */
export function sortAlerts<T extends { audiences: string[] | null; started_at: string; ended_at: string | null }>(
  alerts: readonly T[],
): T[] {
  return [...alerts].sort((a, b) => {
    const activeDiff = Number(a.ended_at !== null) - Number(b.ended_at !== null);
    if (activeDiff !== 0) return activeDiff;
    const rankDiff = audienceRank(a.audiences) - audienceRank(b.audiences);
    if (rankDiff !== 0) return rankDiff;
    return Date.parse(b.started_at) - Date.parse(a.started_at);
  });
}
