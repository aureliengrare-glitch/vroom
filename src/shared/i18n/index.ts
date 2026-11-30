export { catalogs } from './catalogs.ts';
export type { Messages } from './en.ts';
export { en } from './en.ts';
export {
  isLanguagePref,
  isLocaleId,
  type LanguagePref,
  LOCALE_BCP47,
  LOCALE_NATIVE_NAME,
  LOCALES,
  type LocaleId,
  matchDeviceLocale,
  resolveLocale,
  resolvePushLocale,
} from './locales.ts';
export {
  bcp47,
  collectKeys,
  getActiveLocale,
  getMessages,
  interpolate,
  type MessageKey,
  type MessageVars,
  setActiveLocale,
  t,
} from './runtime.ts';
