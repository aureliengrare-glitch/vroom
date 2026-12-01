import { useEffect, useMemo, useState } from 'preact/hooks';
import type { MessageKey } from '../../shared/i18n/runtime.ts';
import { findHomePlace, type Place, placeDisplayName } from '../../shared/places.ts';
import type { AppSettings } from '../../shared/settings.ts';
import type { Trip } from '../../shared/upstream-types.ts';
import { listAvailableCountries, type TripCountries } from '../lib/country.ts';
import { useT } from '../lib/i18n.tsx';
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
  formatPlaceFilter,
  type PlaceFilterDirection,
  parsePlaceFilter,
  type TempBucket,
  type TimeOfDayFilter,
  type TripFilters,
  type TripSort,
} from '../lib/trip-filters.ts';
import { navigate, ROUTES } from '../router.ts';
import { HapticButton } from './Haptic.tsx';
import { PlaceIcon } from './PlaceIcon.tsx';
import { Sheet } from './Sheet.tsx';
import { SegmentedControl } from './Ui.tsx';

type Opt<T> = { value: T; labelKey: MessageKey };

const SORT_OPTIONS: readonly Opt<TripSort>[] = [
  { value: 'newest', labelKey: 'filters.newest' },
  { value: 'oldest', labelKey: 'filters.oldest' },
  { value: 'distance', labelKey: 'filters.longestDistance' },
  { value: 'duration', labelKey: 'filters.longestDuration' },
  { value: 'efficiency', labelKey: 'filters.mostEfficient' },
];

const RANGE_OPTIONS: readonly Opt<DateRangePreset | null>[] = [
  { value: null, labelKey: 'filters.any' },
  { value: '7d', labelKey: 'filters.last7' },
  { value: '30d', labelKey: 'filters.last30' },
  { value: 'month', labelKey: 'filters.thisMonth' },
  { value: 'year', labelKey: 'filters.thisYear' },
  { value: 'custom', labelKey: 'filters.custom' },
];

const DURATION_OPTIONS: readonly Opt<DurationBucket | null>[] = [
  { value: null, labelKey: 'filters.any' },
  { value: 'under15', labelKey: 'filters.under15' },
  { value: '15-60', labelKey: 'filters.from15to60' },
  { value: '1-3h', labelKey: 'filters.from1to3h' },
  { value: 'over3h', labelKey: 'filters.over3h' },
];

const DISTANCE_OPTIONS: readonly Opt<DistanceBucket | null>[] = [
  { value: null, labelKey: 'filters.any' },
  { value: 'under10', labelKey: 'filters.under10' },
  { value: '10-50', labelKey: 'filters.from10to50' },
  { value: '50-150', labelKey: 'filters.from50to150' },
  { value: 'over150', labelKey: 'filters.over150' },
];

const WHEN_OPTIONS: readonly Opt<'any' | DayOfWeekFilter>[] = [
  { value: 'any', labelKey: 'filters.any' },
  { value: 'weekday', labelKey: 'filters.weekday' },
  { value: 'weekend', labelKey: 'filters.weekend' },
];

const LIGHT_OPTIONS: readonly Opt<'any' | TimeOfDayFilter>[] = [
  { value: 'any', labelKey: 'filters.any' },
  { value: 'day', labelKey: 'filters.day' },
  { value: 'night', labelKey: 'filters.night' },
];

const EFFICIENCY_OPTIONS: readonly Opt<EfficiencyBucket | null>[] = [
  { value: null, labelKey: 'filters.any' },
  { value: 'under150', labelKey: 'filters.under150' },
  { value: '150-200', labelKey: 'filters.from150to200' },
  { value: 'over200', labelKey: 'filters.over200' },
];

const ASSISTED_OPTIONS: readonly Opt<AssistedFilter | null>[] = [
  { value: null, labelKey: 'filters.any' },
  { value: 'yes', labelKey: 'filters.withAssisted' },
  { value: 'no', labelKey: 'filters.withoutAssisted' },
  { value: 'mostly', labelKey: 'filters.mostlyAssisted' },
];

const DIRECTION_OPTIONS: readonly Opt<PlaceFilterDirection>[] = [
  { value: 'any', labelKey: 'filters.placeEither' },
  { value: 'start', labelKey: 'filters.placeStart' },
  { value: 'end', labelKey: 'filters.placeEnd' },
];

const TEMP_OPTIONS: readonly Opt<TempBucket | null>[] = [
  { value: null, labelKey: 'filters.any' },
  { value: 'cold', labelKey: 'filters.cold' },
  { value: 'mild', labelKey: 'filters.mild' },
  { value: 'hot', labelKey: 'filters.hot' },
];

const HIGHWAY_OPTIONS: readonly Opt<'any' | 'highway'>[] = [
  { value: 'any', labelKey: 'filters.any' },
  { value: 'highway', labelKey: 'filters.highwayOnly' },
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
  const t = useT();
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
            {t(opt.labelKey)}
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
  places,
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
  places: readonly Place[];
  showAssisted: boolean;
  onApply: (next: TripFilters) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<TripFilters>(filters);

  useEffect(() => {
    if (open) setDraft(filters);
  }, [open, filters]);

  const homePlace = useMemo(() => findHomePlace(places), [places]);
  const parsedDraftPlace = useMemo(() => parsePlaceFilter(draft.place), [draft.place]);

  const selectedPlace = useMemo(() => {
    if (!parsedDraftPlace) return null;
    if (parsedDraftPlace.target === 'home') return homePlace;
    return places.find((p) => p.id === parsedDraftPlace.id) ?? null;
  }, [parsedDraftPlace, homePlace, places]);

  const selectedDirection: PlaceFilterDirection = parsedDraftPlace?.direction ?? 'any';

  const countries = useMemo(
    () => listAvailableCountries(trips, countryIndex, draft.country),
    [trips, countryIndex, draft.country],
  );

  const previewCount = useMemo(
    () => (open ? filterAndSortTrips(trips, draft, { settings, places, countryIndex }).length : 0),
    [open, trips, draft, settings, places, countryIndex],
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

  const subtitle = t('trips.countOf', { shown: previewCount, total: trips.length });
  const homeLabel = homePlace ? placeDisplayName(homePlace, t('common.home')) : t('common.home');
  const homeQuickActive = draft.place === 'home_any' || (homePlace !== null && draft.place === `${homePlace.id}:any`);

  return (
    <Sheet
      open={open}
      title={t('filters.title')}
      subtitle={subtitle}
      onClose={onClose}
      footer={
        <div class="filter-sheet-footer">
          <HapticButton class="btn filter-sheet-footer__btn" disabled={!hasDraftChangesOrActive} onClick={handleReset}>
            {t('filters.reset')}
          </HapticButton>
          <HapticButton class="btn btn--primary filter-sheet-footer__btn" onClick={handleApply}>
            {t('filters.apply')}
          </HapticButton>
        </div>
      }
    >
      <div class="stack">
        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.quick')}</span>
          </div>
          <fieldset class="filter-bar" aria-label={t('filters.quickHint')}>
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
              {t('filters.days7')}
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
              {t('filters.days30')}
            </HapticButton>
            {homePlace && (
              <HapticButton
                class={homeQuickActive ? 'chip-btn filter-chip filter-chip--active' : 'chip-btn filter-chip'}
                aria-pressed={homeQuickActive}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    place: homeQuickActive ? null : 'home_any',
                  }))
                }
              >
                {homeLabel}
              </HapticButton>
            )}
          </fieldset>
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.sort')}</span>
          </div>
          <OptionChips
            options={SORT_OPTIONS}
            value={draft.sort}
            onChange={(sort) => setDraft((prev) => ({ ...prev, sort }))}
            ariaLabel={t('filters.sortHint')}
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.period')}</span>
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
            ariaLabel={t('filters.periodHint')}
          />
          {draft.range === 'custom' && (
            <div class="grid-2 filter-date-row">
              <label class="field">
                <span class="field__label">{t('filters.from')}</span>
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
                <span class="field__label">{t('filters.to')}</span>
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
            <span class="sheet-section-label">{t('filters.duration')}</span>
          </div>
          <OptionChips
            options={DURATION_OPTIONS}
            value={draft.duration}
            onChange={(duration) => setDraft((prev) => ({ ...prev, duration }))}
            ariaLabel={t('filters.durationHint')}
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.distance')}</span>
          </div>
          <OptionChips
            options={DISTANCE_OPTIONS}
            value={draft.distance}
            onChange={(distance) => setDraft((prev) => ({ ...prev, distance }))}
            ariaLabel={t('filters.distanceHint')}
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.day')}</span>
          </div>
          <SegmentedControl
            options={WHEN_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
            value={draft.when ?? 'any'}
            onChange={(val) => setDraft((prev) => ({ ...prev, when: val === 'any' ? null : val }))}
            ariaLabel={t('filters.dayHint')}
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.timeOfDay')}</span>
            <span class="filter-group__hint">{t('filters.timeHint')}</span>
          </div>
          <SegmentedControl
            options={LIGHT_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
            value={draft.light ?? 'any'}
            onChange={(val) => setDraft((prev) => ({ ...prev, light: val === 'any' ? null : val }))}
            ariaLabel={t('filters.timeHint')}
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.efficiency')}</span>
          </div>
          <OptionChips
            options={EFFICIENCY_OPTIONS}
            value={draft.efficiency}
            onChange={(efficiency) => setDraft((prev) => ({ ...prev, efficiency }))}
            ariaLabel={t('filters.efficiencyHint')}
          />
        </section>

        {showAssisted && (
          <section class="filter-group">
            <div class="filter-group__header">
              <span class="sheet-section-label">{t('filters.assisted')}</span>
            </div>
            <OptionChips
              options={ASSISTED_OPTIONS}
              value={draft.assisted}
              onChange={(assisted) => setDraft((prev) => ({ ...prev, assisted }))}
              ariaLabel={t('filters.assistedHint')}
            />
          </section>
        )}

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.place')}</span>
          </div>
          {places.length > 0 ? (
            <div class="stack-sm">
              <fieldset class="filter-options" aria-label={t('filters.placeHint')}>
                <HapticButton
                  class={draft.place === null ? 'filter-option filter-option--active' : 'filter-option'}
                  aria-pressed={draft.place === null}
                  onClick={() => setDraft((prev) => ({ ...prev, place: null }))}
                >
                  {t('filters.any')}
                </HapticButton>
                {places.map((p) => {
                  const active = selectedPlace?.id === p.id;
                  const label = placeDisplayName(p, t('common.home'));
                  return (
                    <HapticButton
                      key={p.id}
                      class={active ? 'filter-option filter-option--active' : 'filter-option'}
                      aria-pressed={active}
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          place: active ? null : formatPlaceFilter(p, selectedPlace ? selectedDirection : 'any'),
                        }))
                      }
                    >
                      <PlaceIcon icon={p.icon} size={14} />
                      <span>{label}</span>
                    </HapticButton>
                  );
                })}
              </fieldset>
              {selectedPlace && (
                <SegmentedControl
                  options={DIRECTION_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
                  value={selectedDirection}
                  onChange={(dir) =>
                    setDraft((prev) => ({
                      ...prev,
                      place: formatPlaceFilter(selectedPlace, dir),
                    }))
                  }
                  ariaLabel={t('filters.placeDirectionHint')}
                />
              )}
            </div>
          ) : (
            <div class="hint-banner">
              <span>{t('places.noPlacesYet')}</span>
              <HapticButton
                class="hint-banner__cta"
                onClick={() => {
                  onClose();
                  navigate(`${ROUTES.settings}#places`);
                }}
              >
                {t('places.managePlaces')}
              </HapticButton>
            </div>
          )}
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.country')}</span>
            <span class="filter-group__hint">{t('filters.computedOffline')}</span>
          </div>
          {countries.length > 0 ? (
            <fieldset class="country-list" aria-label={t('filters.countryHint')}>
              <HapticButton
                class={draft.country === null ? 'country-row country-row--active' : 'country-row'}
                aria-pressed={draft.country === null}
                onClick={() => setDraft((prev) => ({ ...prev, country: null }))}
              >
                <span>{t('filters.anyCountry')}</span>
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
            <p class="field__hint">{t('filters.noCountryData')}</p>
          )}
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.temp')}</span>
          </div>
          <OptionChips
            options={TEMP_OPTIONS}
            value={draft.temp}
            onChange={(temp) => setDraft((prev) => ({ ...prev, temp }))}
            ariaLabel={t('filters.tempHint')}
          />
        </section>

        <section class="filter-group">
          <div class="filter-group__header">
            <span class="sheet-section-label">{t('filters.highway')}</span>
            <span class="filter-group__hint">{t('filters.highwayHelp')}</span>
          </div>
          <SegmentedControl
            options={HIGHWAY_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
            value={draft.highway ? 'highway' : 'any'}
            onChange={(val) => setDraft((prev) => ({ ...prev, highway: val === 'highway' }))}
            ariaLabel={t('filters.highwayHint')}
          />
        </section>
      </div>
    </Sheet>
  );
}
