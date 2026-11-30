import { useEffect, useMemo, useState } from 'preact/hooks';
import { hasHome } from '../../shared/charging.ts';
import type { AppSettings } from '../../shared/settings.ts';
import type { Trip } from '../../shared/upstream-types.ts';
import { listAvailableCountries, type TripCountries } from '../lib/country.ts';
import {
  type AssistedFilter,
  activeFilterCount,
  type DateRangePreset,
  type DayOfWeekFilter,
  DEFAULT_TRIP_FILTERS,
  type DistanceBucket,
  type DurationBucket,
  type EfficiencyBucket,
  filterAndSortTrips,
  type HomePlaceFilter,
  type TempBucket,
  type TimeOfDayFilter,
  type TripFilters,
  type TripSort,
} from '../lib/trip-filters.ts';
import { navigate, ROUTES } from '../router.ts';
import { HapticButton } from './Haptic.tsx';
import { Sheet } from './Sheet.tsx';
import { SegmentedControl, type SegmentOption } from './Ui.tsx';

type Opt<T> = { value: T; label: string };

const SORT_OPTIONS: readonly Opt<TripSort>[] = [
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'distance', label: 'Longest distance' },
  { value: 'duration', label: 'Longest duration' },
  { value: 'efficiency', label: 'Most efficient' },
];

const RANGE_OPTIONS: readonly Opt<DateRangePreset | null>[] = [
  { value: null, label: 'Any' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'month', label: 'This month' },
  { value: 'year', label: 'This year' },
  { value: 'custom', label: 'Custom' },
];

const DURATION_OPTIONS: readonly Opt<DurationBucket | null>[] = [
  { value: null, label: 'Any' },
  { value: 'under15', label: '< 15 min' },
  { value: '15-60', label: '15–60 min' },
  { value: '1-3h', label: '1–3 h' },
  { value: 'over3h', label: '3 h+' },
];

const DISTANCE_OPTIONS: readonly Opt<DistanceBucket | null>[] = [
  { value: null, label: 'Any' },
  { value: 'under10', label: '< 10 km' },
  { value: '10-50', label: '10–50 km' },
  { value: '50-150', label: '50–150 km' },
  { value: 'over150', label: '150+ km' },
];

const WHEN_OPTIONS: readonly SegmentOption<'any' | DayOfWeekFilter>[] = [
  { value: 'any', label: 'Any' },
  { value: 'weekday', label: 'Weekday' },
  { value: 'weekend', label: 'Weekend' },
];

const LIGHT_OPTIONS: readonly SegmentOption<'any' | TimeOfDayFilter>[] = [
  { value: 'any', label: 'Any' },
  { value: 'day', label: 'Day' },
  { value: 'night', label: 'Night' },
];

const EFFICIENCY_OPTIONS: readonly Opt<EfficiencyBucket | null>[] = [
  { value: null, label: 'Any' },
  { value: 'under150', label: '< 150 Wh/km' },
  { value: '150-200', label: '150–200 Wh/km' },
  { value: 'over200', label: '> 200 Wh/km' },
];

const ASSISTED_OPTIONS: readonly Opt<AssistedFilter | null>[] = [
  { value: null, label: 'Any' },
  { value: 'yes', label: 'With' },
  { value: 'no', label: 'Without' },
  { value: 'mostly', label: 'Mostly (≥ 50%)' },
];

const HOME_OPTIONS: readonly Opt<HomePlaceFilter | null>[] = [
  { value: null, label: 'Any' },
  { value: 'home_any', label: 'Either end' },
  { value: 'home_start', label: 'From home' },
  { value: 'home_end', label: 'To home' },
];

const TEMP_OPTIONS: readonly Opt<TempBucket | null>[] = [
  { value: null, label: 'Any' },
  { value: 'cold', label: 'Cold (< 10 °C)' },
  { value: 'mild', label: 'Mild (10–25 °C)' },
  { value: 'hot', label: 'Hot (> 25 °C)' },
];

const HIGHWAY_OPTIONS: readonly SegmentOption<'any' | 'highway'>[] = [
  { value: 'any', label: 'Any' },
  { value: 'highway', label: 'Highway only' },
];

function OptionChips<T extends string | null>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: readonly Opt<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
}) {
  return (
    <fieldset class="filter-options" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <HapticButton
            key={opt.value ?? '__any'}
            class={active ? 'filter-option filter-option--active' : 'filter-option'}
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </HapticButton>
        );
      })}
    </fieldset>
  );
}

export function TripFiltersSheet({
  open,
  filters,
  trips,
  countryIndex,
  settings,
  showAssisted,
  onApply,
  onReset,
  onClose,
}: {
  open: boolean;
  filters: TripFilters;
  trips: readonly Trip[];
  countryIndex: ReadonlyMap<number, TripCountries>;
  settings: AppSettings;
  showAssisted: boolean;
  onApply: (next: TripFilters) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<TripFilters>(filters);

  useEffect(() => {
    if (open) setDraft(filters);
  }, [open, filters]);

  const homeConfigured = hasHome(settings);

  const countries = useMemo(
    () => listAvailableCountries(trips, countryIndex, draft.country),
    [trips, countryIndex, draft.country],
  );

  const previewCount = useMemo(
    () => (open ? filterAndSortTrips(trips, draft, { settings, countryIndex }).length : 0),
    [open, trips, draft, settings, countryIndex],
  );

  const hasDraftChangesOrActive =
    activeFilterCount(draft) > 0 ||
    draft.sort !== 'newest' ||
    activeFilterCount(filters) > 0 ||
    filters.sort !== 'newest';

  const handleApply = () => {
    const normalized: TripFilters =
      draft.range === 'custom' && !draft.from && !draft.to ? { ...draft, range: null, from: null, to: null } : draft;
    onApply(normalized);
  };

  const handleReset = () => {
    setDraft(DEFAULT_TRIP_FILTERS);
    onReset();
  };

  const subtitle = `${previewCount} of ${trips.length} trip${trips.length === 1 ? '' : 's'}`;

  return (
    <Sheet
      open={open}
      title="Filter & sort"
      subtitle={subtitle}
      onClose={onClose}
      footer={
        <div class="filter-sheet-footer">
          <HapticButton class="btn filter-sheet-footer__btn" disabled={!hasDraftChangesOrActive} onClick={handleReset}>
            Reset
          </HapticButton>
          <HapticButton class="btn btn--primary filter-sheet-footer__btn" onClick={handleApply}>
            Apply
          </HapticButton>
        </div>
      }
    >
      <div class="stack">
        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Quick filters</span>
          </div>
          <fieldset class="filter-bar" aria-label="Quick trip filters">
            <HapticButton
              class={draft.range === '7d' ? 'chip-btn filter-chip filter-chip--active' : 'chip-btn filter-chip'}
              aria-pressed={draft.range === '7d'}
              onClick={() =>
                setDraft((prev) => ({
                  ...prev,
                  range: prev.range === '7d' ? null : '7d',
                  from: null,
                  to: null,
                }))
              }
            >
              7 days
            </HapticButton>
            <HapticButton
              class={draft.range === '30d' ? 'chip-btn filter-chip filter-chip--active' : 'chip-btn filter-chip'}
              aria-pressed={draft.range === '30d'}
              onClick={() =>
                setDraft((prev) => ({
                  ...prev,
                  range: prev.range === '30d' ? null : '30d',
                  from: null,
                  to: null,
                }))
              }
            >
              30 days
            </HapticButton>
            {homeConfigured && (
              <HapticButton
                class={draft.place === 'home_any' ? 'chip-btn filter-chip filter-chip--active' : 'chip-btn filter-chip'}
                aria-pressed={draft.place === 'home_any'}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    place: prev.place === 'home_any' ? null : 'home_any',
                  }))
                }
              >
                Home
              </HapticButton>
            )}
          </fieldset>
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Sort</span>
          </div>
          <OptionChips
            options={SORT_OPTIONS}
            value={draft.sort}
            onChange={(sort) => setDraft((prev) => ({ ...prev, sort }))}
            ariaLabel="Sort trips"
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Period</span>
          </div>
          <OptionChips
            options={RANGE_OPTIONS}
            value={draft.range}
            onChange={(range) =>
              setDraft((prev) => ({
                ...prev,
                range,
                from: range === 'custom' ? prev.from : null,
                to: range === 'custom' ? prev.to : null,
              }))
            }
            ariaLabel="Filter by period"
          />
          {draft.range === 'custom' && (
            <div class="grid-2 filter-date-row">
              <label class="field">
                <span class="field__label">From</span>
                <input
                  type="date"
                  value={draft.from ?? ''}
                  max={draft.to ?? undefined}
                  onInput={(e) => {
                    const v = (e.target as HTMLInputElement).value.trim();
                    setDraft((prev) => ({ ...prev, from: v || null }));
                  }}
                />
              </label>
              <label class="field">
                <span class="field__label">To</span>
                <input
                  type="date"
                  value={draft.to ?? ''}
                  min={draft.from ?? undefined}
                  onInput={(e) => {
                    const v = (e.target as HTMLInputElement).value.trim();
                    setDraft((prev) => ({ ...prev, to: v || null }));
                  }}
                />
              </label>
            </div>
          )}
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Duration</span>
          </div>
          <OptionChips
            options={DURATION_OPTIONS}
            value={draft.duration}
            onChange={(duration) => setDraft((prev) => ({ ...prev, duration }))}
            ariaLabel="Filter by duration"
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Distance</span>
          </div>
          <OptionChips
            options={DISTANCE_OPTIONS}
            value={draft.distance}
            onChange={(distance) => setDraft((prev) => ({ ...prev, distance }))}
            ariaLabel="Filter by distance"
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Day</span>
          </div>
          <SegmentedControl
            options={WHEN_OPTIONS}
            value={draft.when ?? 'any'}
            onChange={(val) => setDraft((prev) => ({ ...prev, when: val === 'any' ? null : val }))}
            ariaLabel="Filter by weekday or weekend"
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Time of day</span>
            <span class="filter-group__hint">Day 07:00–19:00</span>
          </div>
          <SegmentedControl
            options={LIGHT_OPTIONS}
            value={draft.light ?? 'any'}
            onChange={(val) => setDraft((prev) => ({ ...prev, light: val === 'any' ? null : val }))}
            ariaLabel="Filter by day or night"
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Efficiency</span>
          </div>
          <OptionChips
            options={EFFICIENCY_OPTIONS}
            value={draft.efficiency}
            onChange={(efficiency) => setDraft((prev) => ({ ...prev, efficiency }))}
            ariaLabel="Filter by efficiency"
          />
        </section>

        {showAssisted && (
          <section class="filter-group">
            <div class="filter-group__header">
              <span class="sheet-section-label">Assisted driving</span>
            </div>
            <OptionChips
              options={ASSISTED_OPTIONS}
              value={draft.assisted}
              onChange={(assisted) => setDraft((prev) => ({ ...prev, assisted }))}
              ariaLabel="Filter by assisted driving"
            />
          </section>
        )}

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Home</span>
          </div>
          {homeConfigured ? (
            <OptionChips
              options={HOME_OPTIONS}
              value={draft.place}
              onChange={(place) => setDraft((prev) => ({ ...prev, place }))}
              ariaLabel="Filter by Home"
            />
          ) : (
            <div class="hint-banner">
              <span>Home location is not set.</span>
              <HapticButton
                class="hint-banner__cta"
                onClick={() => {
                  onClose();
                  navigate(ROUTES.settings);
                }}
              >
                Set home
              </HapticButton>
            </div>
          )}
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Country</span>
            <span class="filter-group__hint">Computed offline</span>
          </div>
          {countries.length > 0 ? (
            <fieldset class="country-list" aria-label="Filter by country">
              <HapticButton
                class={draft.country === null ? 'country-row country-row--active' : 'country-row'}
                aria-pressed={draft.country === null}
                onClick={() => setDraft((prev) => ({ ...prev, country: null }))}
              >
                <span>Any country</span>
                <span class="country-row__count num">{trips.length}</span>
              </HapticButton>
              {countries.map((c) => {
                const active = draft.country === c.code;
                return (
                  <HapticButton
                    key={c.code}
                    class={active ? 'country-row country-row--active' : 'country-row'}
                    aria-pressed={active}
                    onClick={() => setDraft((prev) => ({ ...prev, country: active ? null : c.code }))}
                  >
                    <span>{c.name}</span>
                    <span class="country-row__count num">{c.count}</span>
                  </HapticButton>
                );
              })}
            </fieldset>
          ) : (
            <p class="field__hint">No country coordinates found in loaded trips.</p>
          )}
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Outside temperature</span>
          </div>
          <OptionChips
            options={TEMP_OPTIONS}
            value={draft.temp}
            onChange={(temp) => setDraft((prev) => ({ ...prev, temp }))}
            ariaLabel="Filter by outside temperature"
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">Highway</span>
            <span class="filter-group__hint">Avg ≥ 80 or max ≥ 110 km/h</span>
          </div>
          <SegmentedControl
            options={HIGHWAY_OPTIONS}
            value={draft.highway ? 'highway' : 'any'}
            onChange={(val) => setDraft((prev) => ({ ...prev, highway: val === 'highway' }))}
            ariaLabel="Filter highway trips"
          />
        </section>
      </div>
    </Sheet>
  );
}
