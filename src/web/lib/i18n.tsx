import { type ComponentChildren, createContext } from 'preact';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'preact/hooks';
import {
  bcp47,
  isLanguagePref,
  type LanguagePref,
  type LocaleId,
  type MessageKey,
  type MessageVars,
  resolveLocale,
  setActiveLocale,
  t as translate,
} from '../../shared/i18n/index.ts';
import { configureFormat, getTimeZone } from './format.ts';

export const LANGUAGE_STORAGE_KEY = 'vroom.language';

export function deviceLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  const list = [...(navigator.languages ?? [])];
  if (navigator.language) list.push(navigator.language);
  return list;
}

export function readStoredLanguagePref(): LanguagePref | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isLanguagePref(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeStoredLanguagePref(pref: LanguagePref): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, pref);
  } catch {
    // Ignore quota / private-mode failures.
  }
}

export function applyUiLocale(pref: LanguagePref, timeZone?: string): LocaleId {
  const locale = resolveLocale(pref, deviceLanguages());
  setActiveLocale(locale);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = bcp47(locale);
  }
  configureFormat({ locale: bcp47(locale), timeZone: timeZone ?? getTimeZone() });
  return locale;
}

interface I18nContextValue {
  pref: LanguagePref;
  locale: LocaleId;
  t: (key: MessageKey, vars?: MessageVars) => string;
  setPref: (pref: LanguagePref) => void;
}

const I18nContext = createContext<I18nContextValue>({
  pref: 'auto',
  locale: 'en',
  t: (key, vars) => translate(key, vars),
  setPref: () => {},
});

export function I18nProvider({
  languagePref,
  timeZone,
  children,
}: {
  languagePref?: LanguagePref;
  timeZone?: string;
  children: ComponentChildren;
}) {
  const [pref, setPrefState] = useState<LanguagePref>(() => readStoredLanguagePref() ?? 'auto');

  useEffect(() => {
    if (languagePref !== undefined) {
      setPrefState(languagePref);
      writeStoredLanguagePref(languagePref);
    }
  }, [languagePref]);

  const locale = resolveLocale(pref, deviceLanguages());

  useLayoutEffect(() => {
    applyUiLocale(pref, timeZone);
  }, [pref, locale, timeZone]);

  const setPref = useCallback(
    (next: LanguagePref) => {
      setPrefState(next);
      writeStoredLanguagePref(next);
      applyUiLocale(next, timeZone);
    },
    [timeZone],
  );

  const t = useCallback((key: MessageKey, vars?: MessageVars) => translate(key, vars, locale), [locale]);

  const value = useMemo<I18nContextValue>(() => ({ pref, locale, t, setPref }), [pref, locale, t, setPref]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export function useT(): I18nContextValue['t'] {
  return useI18n().t;
}
