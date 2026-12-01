/**
 * Owner settings kept in the dashboard's own database (not the ingestor): charging prices and
 * currency, the home location used to classify AC sessions, the tire low-pressure threshold,
 * the haptics toggle, the UI language, and smart notification preferences. Shared so the server validates and
 * stores the same shape the UI edits.
 */

import type { LanguagePref } from './i18n/locales.ts';
import { DEFAULT_NOTIFICATION_PREFS, type NotificationPrefs, type NotificationPrefsPatch } from './notifications.ts';
import type { Place } from './places.ts';

export interface AppSettings {
  /** ISO 4217 code shown after amounts, e.g. "EUR". */
  currency: string;
  /** Price per kWh for AC sessions at home; null = not set ("Set price" in the UI). */
  homePricePerKwh: number | null;
  /** Estimated Supercharger price per kWh; null = not set. */
  superchargerPricePerKwh: number | null;
  /** Price per kWh for other AC / DC sessions; null = not set. */
  otherPricePerKwh: number | null;
  /** Home coordinates (WGS84). Both null = home not set; AC sessions are then all "other AC". */
  homeLat: number | null;
  homeLon: number | null;
  /** Radius around home for the "home" classification, metres. */
  homeRadiusM: number;
  /** Cold tire pressure below which a tire shows as low (bar). Model Y default: 2.6. */
  tireLowPressureBar: number;
  /** Haptic feedback (iOS switch tick / Android vibrate). Default on. */
  haptics: boolean;
  /** UI and notification language. `auto` follows the device. */
  language: LanguagePref;
  /** Smart push notification preferences, thresholds, and quiet hours. */
  notifications: NotificationPrefs;
}

export type SettingsPatch = Partial<Omit<AppSettings, 'notifications'>> & {
  notifications?: NotificationPrefsPatch;
};

export const CURRENCY_PATTERN = /^[A-Z]{3}$/;
export const DEFAULT_HOME_RADIUS_M = 150;
export const DEFAULT_TIRE_LOW_PRESSURE_BAR = 2.6;

export const DEFAULT_SETTINGS: AppSettings = {
  currency: 'EUR',
  homePricePerKwh: null,
  superchargerPricePerKwh: null,
  otherPricePerKwh: null,
  homeLat: null,
  homeLon: null,
  homeRadiusM: DEFAULT_HOME_RADIUS_M,
  tireLowPressureBar: DEFAULT_TIRE_LOW_PRESSURE_BAR,
  haptics: true,
  language: 'auto',
  notifications: DEFAULT_NOTIFICATION_PREFS,
};

/** Manual cost entered for one charging session (overrides the computed price x kWh). */
export interface ChargeCostOverride {
  vin: string;
  chargeId: number;
  cost: number;
}

export interface SettingsResponse {
  settings: AppSettings;
  chargeCosts: ChargeCostOverride[];
  places: Place[];
  dismissedSuggestions: string[];
}

/** Body of POST /api/charge-costs: cost null deletes the override. */
export interface ChargeCostRequest {
  vin: string;
  chargeId: number;
  cost: number | null;
}

export const SETTINGS_ROUTES = {
  get: '/api/settings', // GET
  save: '/api/settings', // POST {patch}
  chargeCost: '/api/charge-costs', // POST ChargeCostRequest
} as const;
