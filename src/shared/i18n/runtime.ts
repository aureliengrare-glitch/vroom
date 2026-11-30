import { catalogs } from './catalogs.ts';
import type { Messages } from './en.ts';
import { LOCALE_BCP47, type LocaleId, matchDeviceLocale } from './locales.ts';

export type MessageVars = Record<string, string | number>;

type Joined<K, P extends string> = K extends string ? (P extends '' ? K : `${P}.${K}`) : never;

export type MessageKey<T = Messages, P extends string = ''> = T extends string
  ? P
  : {
      [K in keyof T & string]: T[K] extends string ? Joined<K, P> : MessageKey<T[K], Joined<K, P>>;
    }[keyof T & string];

let activeLocale: LocaleId = 'en';

export function getActiveLocale(): LocaleId {
  return activeLocale;
}

export function setActiveLocale(locale: LocaleId): void {
  activeLocale = locale;
}

export function getMessages(locale: LocaleId = activeLocale): Messages {
  return catalogs[locale] ?? catalogs.en;
}

export function interpolate(template: string, vars?: MessageVars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : whole,
  );
}

function lookup(messages: Messages, key: string): string | undefined {
  let cur: unknown = messages;
  for (const part of key.split('.')) {
    if (typeof cur !== 'object' || cur === null || !Object.hasOwn(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'string' ? cur : undefined;
}

/** Translate a dotted key. Unknown keys fall back to English, then to the key itself. */
export function t(key: MessageKey, vars?: MessageVars, locale: LocaleId = activeLocale): string {
  const template = lookup(getMessages(locale), key) ?? lookup(catalogs.en, key);
  if (template === undefined) return key;
  return interpolate(template, vars);
}

export function collectKeys(value: unknown, prefix = ''): string[] {
  if (typeof value === 'string') return prefix ? [prefix] : [];
  if (typeof value !== 'object' || value === null) return [];
  const keys: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    keys.push(...collectKeys(v, prefix ? `${prefix}.${k}` : k));
  }
  return keys;
}

export function bcp47(locale: LocaleId = activeLocale): string {
  return LOCALE_BCP47[locale];
}

export { matchDeviceLocale };
