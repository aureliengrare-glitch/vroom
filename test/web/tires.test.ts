import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE, DEFAULT_TIME_ZONE } from '../../src/shared/brand.ts';
import type { Corner, CornerStates, Timed, TireStatus } from '../../src/shared/signals.ts';
import { configureFormat } from '../../src/web/lib/format.ts';
import { summarizeTires, TIRE_STALE_MS } from '../../src/web/lib/tires.ts';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const FRESH_ISO = '2026-11-30T11:55:00Z'; // 5 min ago (< 15 min)
const STALE_ISO = '2026-11-30T08:00:00Z'; // 4 h ago (> 15 min)
const THRESHOLD = 2.6;

function reading(value: number, updatedAt = FRESH_ISO): Timed<number> {
  return { value, updatedAt };
}

function makeTires(
  pressures: Partial<Record<Corner, Timed<number> | null>>,
  opts: {
    soft?: Partial<CornerStates>;
    hard?: Partial<CornerStates>;
    warnUpdatedAt?: string;
  } = {},
): TireStatus {
  const warnTs = opts.warnUpdatedAt ?? FRESH_ISO;
  return {
    pressures: {
      fl: pressures.fl ?? null,
      fr: pressures.fr ?? null,
      rl: pressures.rl ?? null,
      rr: pressures.rr ?? null,
    },
    softWarnings: opts.soft
      ? {
          value: { fl: false, fr: false, rl: false, rr: false, ...opts.soft },
          updatedAt: warnTs,
        }
      : null,
    hardWarnings: opts.hard
      ? {
          value: { fl: false, fr: false, rl: false, rr: false, ...opts.hard },
          updatedAt: warnTs,
        }
      : null,
  };
}

afterEach(() => {
  configureFormat({ locale: DEFAULT_LOCALE, timeZone: DEFAULT_TIME_ZONE });
});

describe('summarizeTires', () => {
  it('badges All OK only when all 4 corners are present, fresh, and healthy', () => {
    const tires = makeTires({
      fl: reading(2.9, FRESH_ISO),
      fr: reading(2.9, FRESH_ISO),
      rl: reading(2.85, FRESH_ISO),
      rr: reading(2.85, FRESH_ISO),
    });
    const summary = summarizeTires(tires, THRESHOLD, NOW, TIRE_STALE_MS);
    expect(summary.hasData).toBe(true);
    expect(summary.presentCount).toBe(4);
    expect(summary.isStale).toBe(false);
    expect(summary.showLastSeen).toBe(false);
    expect(summary.badge).toEqual({ kind: 'ok', tone: 'ok', label: 'All OK' });
  });

  it('badges Partial 2/4 and never All OK when some corners are missing', () => {
    const tires = makeTires({
      fl: reading(2.9, FRESH_ISO),
      fr: reading(2.85, FRESH_ISO),
      rl: null,
      rr: null,
    });
    const summary = summarizeTires(tires, THRESHOLD, NOW, TIRE_STALE_MS);
    expect(summary.hasData).toBe(true);
    expect(summary.presentCount).toBe(2);
    expect(summary.showLastSeen).toBe(true);
    expect(summary.latestUpdatedAt).toBe(FRESH_ISO);
    expect(summary.badge).toEqual({ kind: 'partial', tone: 'neutral', label: 'Partial 2/4' });
    expect(summary.badge?.label).not.toBe('All OK');
  });

  it('keeps showing all 4 stored pressures when stale, shows Last seen, and never badges All OK', () => {
    configureFormat({ locale: 'en-GB', timeZone: 'Europe/Madrid' });
    const tires = makeTires({
      fl: reading(2.9, STALE_ISO),
      fr: reading(2.88, STALE_ISO),
      rl: reading(2.82, '2026-11-30T07:00:00Z'),
      rr: reading(2.84, '2026-11-30T07:30:00Z'),
    });
    const summary = summarizeTires(tires, THRESHOLD, NOW, TIRE_STALE_MS);
    expect(summary.hasData).toBe(true);
    expect(summary.presentCount).toBe(4);
    expect(summary.isStale).toBe(true);
    expect(summary.showLastSeen).toBe(true);
    expect(summary.latestUpdatedAt).toBe(STALE_ISO);
    expect(summary.corners.map((c) => c.pressureBar)).toEqual([2.9, 2.88, 2.82, 2.84]);
    expect(summary.badge?.kind).toBe('stale');
    expect(summary.badge?.tone).toBe('neutral');
    expect(summary.badge?.label).toMatch(/^Last seen 4 /);
    expect(summary.badge?.label).not.toBe('All OK');
  });

  it('returns empty state (no All OK badge) when all 4 corners are missing', () => {
    const tires = makeTires({});
    const summary = summarizeTires(tires, THRESHOLD, NOW, TIRE_STALE_MS);
    expect(summary.hasData).toBe(false);
    expect(summary.presentCount).toBe(0);
    expect(summary.badge).toBeNull();
    expect(summary.showLastSeen).toBe(false);
  });

  it('prioritizes low pressure, soft warning, and hard warning over OK, partial, and stale', () => {
    // Low pressure on one of 2 partial corners -> warn, never Partial or All OK
    const lowPartial = summarizeTires(
      makeTires({ fl: reading(2.4, FRESH_ISO), fr: reading(2.9, FRESH_ISO) }),
      THRESHOLD,
      NOW,
      TIRE_STALE_MS,
    );
    expect(lowPartial.badge).toEqual({ kind: 'warn', tone: 'warn', label: '1 low' });
    expect(lowPartial.showLastSeen).toBe(true);

    // Soft warning on stale 4/4 tires -> warn
    const softStale = summarizeTires(
      makeTires(
        {
          fl: reading(2.8, STALE_ISO),
          fr: reading(2.8, STALE_ISO),
          rl: reading(2.8, STALE_ISO),
          rr: reading(2.8, STALE_ISO),
        },
        { soft: { rl: true }, warnUpdatedAt: STALE_ISO },
      ),
      THRESHOLD,
      NOW,
      TIRE_STALE_MS,
    );
    expect(softStale.badge).toEqual({ kind: 'warn', tone: 'warn', label: '1 low' });
    expect(softStale.showLastSeen).toBe(true);

    // Hard warning wins with danger tone even alongside a low corner
    const hardFresh = summarizeTires(
      makeTires(
        {
          fl: reading(2.2, FRESH_ISO),
          fr: reading(2.5, FRESH_ISO),
          rl: reading(2.8, FRESH_ISO),
          rr: reading(2.8, FRESH_ISO),
        },
        { hard: { fl: true } },
      ),
      THRESHOLD,
      NOW,
      TIRE_STALE_MS,
    );
    expect(hardFresh.badge).toEqual({ kind: 'danger', tone: 'danger', label: '2 low' });
  });
});
