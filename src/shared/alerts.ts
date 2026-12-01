/**
 * Vehicle alerts (Fleet Telemetry `alerts` record type). Tesla streams raw ECU-prefixed names;
 * known alerts map to localized friendly copy, clean English-only names are humanized, and
 * everything else falls back to a generic localized message so raw ECU codes never appear.
 */

import type { LocaleId } from './i18n/locales.ts';
import { getActiveLocale, type MessageKey, t } from './i18n/runtime.ts';

const ECU_PREFIX_PATTERN = /^[A-Za-z]{2,}_[A-Za-z]\d+_/;

const ALERT_ENTRIES: readonly (readonly [string, MessageKey])[] = [
  // Existing ten keys
  ['TirePressureLow', 'alerts.TirePressureLow'],
  ['LowTirePressure', 'alerts.LowTirePressure'],
  ['TirePressureSoftWarning', 'alerts.TirePressureSoftWarning'],
  ['TirePressureHardWarning', 'alerts.TirePressureHardWarning'],
  ['ChargePortDoorOpen', 'alerts.ChargePortDoorOpen'],
  ['BatteryHeaterOn', 'alerts.BatteryHeaterOn'],
  ['CabinOverheatProtection', 'alerts.CabinOverheatProtection'],
  ['SoftwareUpdateAvailable', 'alerts.SoftwareUpdateAvailable'],
  ['LowBattery', 'alerts.LowBattery'],
  ['LowCharge', 'alerts.LowCharge'],

  // Mapped Tesla alert names & suffixes
  ['VCSEC_a260_prsntPhoneKeyDisconnected', 'alerts.phoneKeyDisconnected'],
  ['prsntPhoneKeyDisconnected', 'alerts.phoneKeyDisconnected'],
  ['PhoneKeyDisconnected', 'alerts.phoneKeyDisconnected'],
  ['APP_w269_autopilotLimited', 'alerts.autopilotLimited'],
  ['autopilotLimited', 'alerts.autopilotLimited'],
  ['APP_w304_lssCamBlockedStatus', 'alerts.cameraBlocked'],
  ['lssCamBlockedStatus', 'alerts.cameraBlocked'],
  ['APP_w264_lssFault', 'alerts.laneSupportFault'],
  ['lssFault', 'alerts.laneSupportFault'],
  ['GTW_w396_alreadyInReverse', 'alerts.alreadyInReverse'],
  ['alreadyInReverse', 'alerts.alreadyInReverse'],
  ['UI_a001_DriverDoorOpen', 'alerts.driverDoorOpen'],
  ['DriverDoorOpen', 'alerts.driverDoorOpen'],
  ['DI_a191_brakeShiftReq', 'alerts.pressBrakeToShift'],
  ['brakeShiftReq', 'alerts.pressBrakeToShift'],

  // Common sibling suffixes
  ['PassengerDoorOpen', 'alerts.passengerDoorOpen'],
  ['RearLeftDoorOpen', 'alerts.rearLeftDoorOpen'],
  ['DriverRearDoorOpen', 'alerts.rearLeftDoorOpen'],
  ['RearRightDoorOpen', 'alerts.rearRightDoorOpen'],
  ['PassengerRearDoorOpen', 'alerts.rearRightDoorOpen'],
  ['FrontTrunkOpen', 'alerts.frontTrunkOpen'],
  ['FrunkOpen', 'alerts.frontTrunkOpen'],
  ['TrunkOpen', 'alerts.trunkOpen'],
  ['RearTrunkOpen', 'alerts.trunkOpen'],
  ['PhoneKeyNotPresent', 'alerts.phoneKeyNotPresent'],
  ['PhoneKeyMissing', 'alerts.phoneKeyNotPresent'],
  ['AutopilotUnavailable', 'alerts.autopilotUnavailable'],
  ['AutosteerUnavailable', 'alerts.autosteerUnavailable'],
  ['LowWasherFluid', 'alerts.lowWasherFluid'],
];

const ALERT_KEYS = new Map<string, MessageKey>(ALERT_ENTRIES);

function normalizeAlertKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const NORMALIZED_ALERT_KEYS = new Map<string, MessageKey>();
for (const [raw, key] of ALERT_ENTRIES) {
  NORMALIZED_ALERT_KEYS.set(normalizeAlertKey(raw), key);
  const stripped = raw.replace(ECU_PREFIX_PATTERN, '');
  if (stripped !== raw) {
    NORMALIZED_ALERT_KEYS.set(normalizeAlertKey(stripped), key);
  }
}

/** ECU acronyms and Tesla internal abbreviations that must never be humanized into user-facing text. */
const CODE_TOKENS = new Set([
  'vcsec',
  'app',
  'gtw',
  'di',
  'ui',
  'bms',
  'tpms',
  'ecu',
  'can',
  'das',
  'epas',
  'hvp',
  'pcs',
  'thc',
  'rcm',
  'sdm',
  'tas',
  'esp',
  'mcu',
  'prsnt',
  'lss',
  'req',
  'sts',
  'flt',
  'err',
  'cfg',
  'cal',
  'msg',
  'ctrl',
  'cam',
  'veh',
  'brk',
  'chg',
  'pwr',
  'btn',
  'sys',
  'ack',
  'cmd',
  'init',
  'aux',
  'diag',
  'ign',
  'bat',
  'soc',
  'hv',
  'lv',
]);

/**
 * Humanizes a stripped alert remainder only when it is clean PascalCase/camelCase of real words
 * (no digits, no underscores, no all-caps ECU acronyms, no internal abbreviations like `prsnt`).
 */
function humanizeCleanEnglish(remainder: string): string | null {
  if (!/^[A-Za-z]+$/.test(remainder)) return null;
  if (/[A-Z]{2,}/.test(remainder)) return null;

  const words = remainder.replace(/([a-z])([A-Z])/g, '$1 $2').split(' ');
  if (words.length < 2) return null;

  for (let i = 0; i < words.length; i++) {
    const w = words[i] as string;
    const minLen = i === 0 && /^[a-z]/.test(w) ? 3 : 2;
    if (w.length < minLen) return null;
    if (!/[aeiouy]/i.test(w)) return null;
    if (CODE_TOKENS.has(w.toLowerCase())) return null;
  }

  return words
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()))
    .join(' ');
}

export function alertLabel(name: string, locale: LocaleId = getActiveLocale()): string {
  const trimmed = name.trim();
  if (!trimmed) return t('alerts.generic', undefined, locale);

  // 1. Exact Tesla name match
  const exact = ALERT_KEYS.get(trimmed);
  if (exact) return t(exact, undefined, locale);

  // 2. Strip ECU prefix + code and match exact or normalized suffix
  const stripped = trimmed.replace(ECU_PREFIX_PATTERN, '');
  const strippedExact = ALERT_KEYS.get(stripped);
  if (strippedExact) return t(strippedExact, undefined, locale);

  const normalized = NORMALIZED_ALERT_KEYS.get(normalizeAlertKey(stripped));
  if (normalized) return t(normalized, undefined, locale);

  // 3. Unknown alert: humanize clean English names only; otherwise localized generic string
  if (locale === 'en') {
    const humanized = humanizeCleanEnglish(stripped);
    if (humanized) return humanized;
  }
  return t('alerts.generic', undefined, locale);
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
