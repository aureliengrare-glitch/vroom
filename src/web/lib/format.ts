/** Display formatting. Locale follows the active UI language; time zone comes from server config. */
import { DEFAULT_LOCALE, DEFAULT_TIME_ZONE } from '../../shared/brand.ts';
import { t } from '../../shared/i18n/runtime.ts';

export const MISSING = '—';

export let LOCALE = DEFAULT_LOCALE;
export let TIME_ZONE = DEFAULT_TIME_ZONE;

let dateTimeFmt = makeDateTimeFmt();
let dateFmt = makeDateFmt();
let timeFmt = makeTimeFmt();
let monthFmt = makeMonthFmt();
let relativeFmt = makeRelativeFmt();
let numberCache = new Map<string, Intl.NumberFormat>();
let currencyCache = new Map<string, Intl.NumberFormat>();

function makeDateTimeFmt(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function makeDateFmt(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function makeTimeFmt(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
  });
}

function makeMonthFmt(): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: 'UTC',
    month: 'short',
    year: 'numeric',
  });
}

function makeRelativeFmt(): Intl.RelativeTimeFormat {
  return new Intl.RelativeTimeFormat(LOCALE, {
    style: 'short',
    numeric: 'always',
  });
}

/** Apply BCP 47 locale and IANA time zone (UI language + server TIME_ZONE). */
export function configureFormat(opts: { locale: string; timeZone: string }): void {
  const locale = opts.locale.trim() || DEFAULT_LOCALE;
  const timeZone = opts.timeZone.trim() || DEFAULT_TIME_ZONE;
  if (locale === LOCALE && timeZone === TIME_ZONE) return;
  LOCALE = locale;
  TIME_ZONE = timeZone;
  dateTimeFmt = makeDateTimeFmt();
  dateFmt = makeDateFmt();
  timeFmt = makeTimeFmt();
  monthFmt = makeMonthFmt();
  relativeFmt = makeRelativeFmt();
  numberCache = new Map();
  currencyCache = new Map();
}

export function getLocale(): string {
  return LOCALE;
}

export function getTimeZone(): string {
  return TIME_ZONE;
}

/** "12.5 km" / "—". Uses Intl.NumberFormat(LOCALE) with `digits` fraction digits. */
export function formatNumber(value: number | null | undefined, unit?: string, digits?: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return MISSING;
  const key = String(digits !== undefined ? digits : 'default');
  let fmt = numberCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(LOCALE, {
      minimumFractionDigits: digits !== undefined ? digits : 0,
      maximumFractionDigits: digits !== undefined ? digits : 1,
    });
    numberCache.set(key, fmt);
  }
  const text = fmt.format(value);
  return unit ? `${text} ${unit}` : text;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return MISSING;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return MISSING;
  return dateTimeFmt.format(new Date(ms));
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return MISSING;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return MISSING;
  return dateFmt.format(new Date(ms));
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return MISSING;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return MISSING;
  return timeFmt.format(new Date(ms));
}

/** "just now", "2 min. ago" (Intl.RelativeTimeFormat). `now` injectable for tests. */
export function formatRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return MISSING;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return MISSING;
  const diffSec = Math.round((now - ms) / 1000);
  if (diffSec < 45) return t('format.justNow');
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return relativeFmt.format(-diffMin, 'minute');
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return relativeFmt.format(-diffHour, 'hour');
  const diffDay = Math.round(diffHour / 24);
  return relativeFmt.format(-diffDay, 'day');
}

/** "1 h 12 min" from milliseconds. */
export function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return MISSING;
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 1) return t('format.lessThanOneMin');
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  const min = t('format.min');
  const hour = t('format.h');
  if (hours === 0) return `${mins} ${min}`;
  if (mins === 0) return `${hours} ${hour}`;
  return `${hours} ${hour} ${mins} ${min}`;
}

/** Format duration in minutes (e.g. TimeToFullCharge). */
export function formatMinutes(minutes: number | null | undefined): string {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) return MISSING;
  return formatDuration(minutes * 60_000);
}

/** Duration in ms between two ISO timestamps, or null if either is missing/invalid. */
export function durationMs(startIso: string | null | undefined, endIso: string | null | undefined): number | null {
  if (!startIso || !endIso) return null;
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

/** Format a monetary amount in the configured locale and ISO 4217 currency (e.g. "€12.40"). */
export function formatCurrency(amount: number | null | undefined, currency: string): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return MISSING;
  let fmt = currencyCache.get(currency);
  if (!fmt) {
    try {
      fmt = new Intl.NumberFormat(LOCALE, {
        style: 'currency',
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      currencyCache.set(currency, fmt);
    } catch {
      return `${formatNumber(amount, undefined, 2)} ${currency}`;
    }
  }
  return fmt.format(amount);
}

/** Format a YYYY-MM calendar key as a short month + year label (e.g. "Nov 2026"). */
export function formatMonthKey(year: number, month: number): string {
  return monthFmt.format(new Date(Date.UTC(year, month - 1, 15)));
}

/** Format a Tesla software-update timestamp (ISO or epoch string); falls back to raw string. */
export function formatTeslaTimestamp(raw: string | null | undefined): string {
  if (!raw) return MISSING;
  const trimmed = raw.trim();
  if (!trimmed) return MISSING;
  const ms = Date.parse(trimmed);
  if (Number.isFinite(ms)) return dateTimeFmt.format(new Date(ms));
  const num = Number(trimmed);
  if (Number.isFinite(num) && num > 1_000_000_000) {
    const epochMs = num > 1e12 ? num : num * 1000;
    return dateTimeFmt.format(new Date(epochMs));
  }
  return trimmed;
}
