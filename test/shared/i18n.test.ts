import { describe, expect, it } from 'vitest';
import { catalogs } from '../../src/shared/i18n/catalogs.ts';
import { en } from '../../src/shared/i18n/en.ts';
import { LOCALES, matchDeviceLocale, resolveLocale, resolvePushLocale } from '../../src/shared/i18n/locales.ts';
import { collectKeys, interpolate, t } from '../../src/shared/i18n/runtime.ts';

const enKeys = collectKeys(en);

describe('i18n catalogs', () => {
  it('covers every supported locale', () => {
    expect(Object.keys(catalogs).sort()).toEqual([...LOCALES].sort());
  });

  it('has the same non-empty keys in every catalog as English', () => {
    const expected = new Set(enKeys);
    expect(expected.size).toBeGreaterThan(500);
    for (const locale of LOCALES) {
      const keys = collectKeys(catalogs[locale]);
      const missing = enKeys.filter((k) => !keys.includes(k));
      const extra = keys.filter((k) => !expected.has(k));
      const empty = keys.filter((k) => {
        let cur: unknown = catalogs[locale];
        for (const part of k.split('.')) {
          cur = (cur as Record<string, unknown>)[part];
        }
        return typeof cur !== 'string' || cur.trim() === '';
      });
      expect({ locale, missing, extra, empty }, `${locale} catalog keys`).toEqual({
        locale,
        missing: [],
        extra: [],
        empty: [],
      });
    }
  });

  it('has no em dashes or en dashes in push or alert strings across all locales', () => {
    const forbidden = /[\u2013\u2014]/;
    for (const locale of LOCALES) {
      for (const [k, v] of Object.entries(catalogs[locale].push)) {
        expect(v, `${locale}.push.${k}`).not.toMatch(forbidden);
      }
      for (const [k, v] of Object.entries(catalogs[locale].alerts)) {
        expect(v, `${locale}.alerts.${k}`).not.toMatch(forbidden);
      }
      for (const [k, v] of Object.entries(catalogs[locale].stats)) {
        if (k.startsWith('usage')) {
          expect(v, `${locale}.stats.${k}`).not.toMatch(forbidden);
        }
      }
      for (const k of ['pullToRefresh', 'releaseToRefresh', 'refreshing'] as const) {
        expect(catalogs[locale].common[k], `${locale}.common.${k}`).not.toMatch(forbidden);
      }
      for (const [k, v] of Object.entries(catalogs[locale].places)) {
        expect(v, `${locale}.places.${k}`).not.toMatch(forbidden);
      }
      expect(catalogs[locale].settings.geonamesCredit, `${locale}.settings.geonamesCredit`).toContain('{source}');
      expect(catalogs[locale].settings.geonamesCredit, `${locale}.settings.geonamesCredit`).not.toMatch(forbidden);
      expect(catalogs[locale].push.testTitle, `${locale}.push.testTitle`).toBe('Vroom');
    }
  });
});

describe('locale resolution', () => {
  it('matches the first supported primary subtag and falls back to English', () => {
    expect(matchDeviceLocale(['pt-BR', 'en'])).toBe('pt');
    expect(matchDeviceLocale(['de-AT'])).toBe('de');
    expect(matchDeviceLocale(['ca', 'ro', 'es-ES'])).toBe('es');
    expect(matchDeviceLocale(['ca', 'ro'])).toBe('en');
    expect(matchDeviceLocale([])).toBe('en');
  });

  it('honours an explicit language and treats auto as the device', () => {
    expect(resolveLocale('pl', ['fr-FR'])).toBe('pl');
    expect(resolveLocale('auto', ['nl-NL', 'en'])).toBe('nl');
    expect(resolveLocale('auto', ['ca'])).toBe('en');
  });

  it('resolves push locale from settings then the subscription', () => {
    expect(resolvePushLocale('de', 'fr')).toBe('de');
    expect(resolvePushLocale('auto', 'it')).toBe('it');
    expect(resolvePushLocale('auto', 'ca')).toBe('en');
    expect(resolvePushLocale('auto', null)).toBe('en');
  });
});

describe('interpolate and t', () => {
  it('replaces named placeholders and leaves unknown ones intact', () => {
    expect(interpolate('Hello {name}', { name: 'Ada' })).toBe('Hello Ada');
    expect(interpolate('{count} of {total}', { count: 4, total: 10 })).toBe('4 of 10');
    expect(interpolate('keep {missing}', {})).toBe('keep {missing}');
  });

  it('translates known keys and interpolates in the given locale', () => {
    expect(t('common.home', undefined, 'en')).toBe('Home');
    expect(t('common.home', undefined, 'fr')).toBe('Domicile');
    expect(t('tires.partial', { count: 2 }, 'en')).toBe('Partial 2/4');
    expect(t('tires.allOk', undefined, 'de')).toBe('Alles in Ordnung');
  });
});
