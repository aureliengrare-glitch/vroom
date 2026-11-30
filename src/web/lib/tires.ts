import { t } from '../../shared/i18n/runtime.ts';
import type { Corner, TireStatus } from '../../shared/signals.ts';
import type { IsoUtc } from '../../shared/upstream-types.ts';
import { formatRelative } from './format.ts';

/** Shared 15-minute live staleness window (also used by LiveView). */
export const TIRE_STALE_MS = 15 * 60_000;

export function tiresEmptyCopy(): string {
  return t('tires.empty');
}

export type TireTone = 'ok' | 'warn' | 'danger' | 'unknown';
export type TireBadgeTone = 'neutral' | 'ok' | 'warn' | 'danger';
export type TireBadgeKind = 'danger' | 'warn' | 'partial' | 'stale' | 'ok';

export interface CornerEval {
  corner: Corner;
  label: string;
  pressureBar: number | null;
  updatedAt: IsoUtc | null;
  soft: boolean;
  hard: boolean;
  low: boolean;
  tone: TireTone;
}

export interface TireBadge {
  kind: TireBadgeKind;
  tone: TireBadgeTone;
  label: string;
}

export interface TireSummary {
  corners: CornerEval[];
  presentCount: number;
  warnings: CornerEval[];
  hasData: boolean;
  /** Newest valid TPMS updated_at across stored corners (or warnings if no pressures exist). */
  latestUpdatedAt: IsoUtc | null;
  /** True when the newest TPMS timestamp is older than staleMs. */
  isStale: boolean;
  /** True when relative "Last seen …" should be shown (stale or incomplete corners). */
  showLastSeen: boolean;
  badge: TireBadge | null;
}

const CORNERS: readonly Corner[] = ['fl', 'fr', 'rl', 'rr'];

const CORNER_KEYS: Record<Corner, 'tires.frontLeft' | 'tires.frontRight' | 'tires.rearLeft' | 'tires.rearRight'> = {
  fl: 'tires.frontLeft',
  fr: 'tires.frontRight',
  rl: 'tires.rearLeft',
  rr: 'tires.rearRight',
};

export function evaluateTires(tires: TireStatus, lowThresholdBar: number): CornerEval[] {
  return CORNERS.map((corner) => {
    const reading = tires.pressures[corner];
    const pressureBar = reading?.value ?? null;
    const updatedAt = reading?.updatedAt ?? null;
    const soft = tires.softWarnings?.value[corner] ?? false;
    const hard = tires.hardWarnings?.value[corner] ?? false;
    const low = pressureBar !== null && pressureBar < lowThresholdBar;
    let tone: TireTone = 'unknown';
    if (hard) tone = 'danger';
    else if (soft || low) tone = 'warn';
    else if (pressureBar !== null) tone = 'ok';
    return { corner, label: t(CORNER_KEYS[corner]), pressureBar, updatedAt, soft, hard, low, tone };
  });
}

export function hasAnyTireData(tires: TireStatus): boolean {
  return CORNERS.some((corner) => tires.pressures[corner] !== null);
}

export function hasAnyTireWarning(tires: TireStatus): boolean {
  return CORNERS.some((corner) => Boolean(tires.softWarnings?.value[corner] || tires.hardWarnings?.value[corner]));
}

function newestTimestamp(candidates: readonly (IsoUtc | null | undefined)[]): IsoUtc | null {
  let bestIso: IsoUtc | null = null;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const iso of candidates) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = iso;
    }
  }
  return bestIso;
}

/**
 * Summarize TPMS pressures, freshness, and badge state.
 * Never returns "All OK" when any corner is missing, when the newest reading is stale
 * (older than `staleMs`), or when any low-pressure / soft / hard warning is active.
 */
export function summarizeTires(
  tires: TireStatus,
  lowThresholdBar: number,
  now = Date.now(),
  staleMs = TIRE_STALE_MS,
): TireSummary {
  const corners = evaluateTires(tires, lowThresholdBar);
  const presentCount = corners.filter((c) => c.pressureBar !== null).length;
  const warnings = corners.filter((c) => c.tone === 'warn' || c.tone === 'danger');
  const hasData = presentCount > 0 || warnings.length > 0;

  const pressureTs = newestTimestamp(corners.map((c) => c.updatedAt));
  const latestUpdatedAt = pressureTs ?? newestTimestamp([tires.hardWarnings?.updatedAt, tires.softWarnings?.updatedAt]);

  const latestMs = latestUpdatedAt ? Date.parse(latestUpdatedAt) : Number.NaN;
  const isStale = Number.isFinite(latestMs) ? now - latestMs > staleMs : presentCount > 0;
  const showLastSeen = latestUpdatedAt !== null && (isStale || presentCount < 4);

  let badge: TireBadge | null = null;
  if (warnings.length > 0) {
    const hasDanger = warnings.some((c) => c.tone === 'danger');
    badge = {
      kind: hasDanger ? 'danger' : 'warn',
      tone: hasDanger ? 'danger' : 'warn',
      label: t('tires.nLow', { count: warnings.length }),
    };
  } else if (presentCount === 0) {
    badge = null;
  } else if (presentCount < 4) {
    badge = {
      kind: 'partial',
      tone: 'neutral',
      label: t('tires.partial', { count: presentCount }),
    };
  } else if (isStale) {
    badge = {
      kind: 'stale',
      tone: 'neutral',
      label: latestUpdatedAt
        ? t('tires.lastSeen', { when: formatRelative(latestUpdatedAt, now) })
        : t('tires.lastReading'),
    };
  } else {
    badge = {
      kind: 'ok',
      tone: 'ok',
      label: t('tires.allOk'),
    };
  }

  return {
    corners,
    presentCount,
    warnings,
    hasData,
    latestUpdatedAt,
    isStale,
    showLastSeen,
    badge,
  };
}
