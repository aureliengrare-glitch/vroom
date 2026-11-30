/** Supported UI locales: popular Latin-script languages on the European continent (no regional languages). */
export const LOCALES = ['en', 'fr', 'es', 'de', 'it', 'pt', 'nl', 'pl'] as const;

export type LocaleId = (typeof LOCALES)[number];

export type LanguagePref = 'auto' | LocaleId;

/** BCP 47 tags used for Intl formatting (European variants). */
export const LOCALE_BCP47: Record<LocaleId, string> = {
  en: 'en-GB',
  fr: 'fr-FR',
  es: 'es-ES',
  de: 'de-DE',
  it: 'it-IT',
  pt: 'pt-PT',
  nl: 'nl-NL',
  pl: 'pl-PL',
};

/** Language names in their own language, for the Settings picker. */
export const LOCALE_NATIVE_NAME: Record<LocaleId, string> = {
  en: 'English',
  fr: 'Français',
  es: 'Español',
  de: 'Deutsch',
  it: 'Italiano',
  pt: 'Português',
  nl: 'Nederlands',
  pl: 'Polski',
};

export function isLocaleId(value: unknown): value is LocaleId {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

export function isLanguagePref(value: unknown): value is LanguagePref {
  return value === 'auto' || isLocaleId(value);
}

/**
 * First `navigator.languages` (or Accept-Language-style) tag whose primary subtag is supported.
 * `pt-BR` → Portuguese, `de-AT` → German, `ca` / `ro` → no match.
 */
export function matchDeviceLocale(languages: readonly string[]): LocaleId {
  for (const raw of languages) {
    const primary = raw.trim().toLowerCase().split(/[-_]/)[0];
    if (isLocaleId(primary)) return primary;
  }
  return 'en';
}

export function resolveLocale(pref: LanguagePref, languages: readonly string[]): LocaleId {
  if (pref !== 'auto' && isLocaleId(pref)) return pref;
  return matchDeviceLocale(languages);
}

/** Settings language wins when not auto; otherwise the subscription locale; else English. */
export function resolvePushLocale(pref: LanguagePref, subscriptionLocale?: string | null): LocaleId {
  if (pref !== 'auto' && isLocaleId(pref)) return pref;
  if (isLocaleId(subscriptionLocale)) return subscriptionLocale;
  return 'en';
}
