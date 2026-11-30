import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { hasHome, isAtHome } from '../../shared/charging.ts';
import type { ParkingCause, ParkingSession, SentryEvent, SentryEventKind, Trip } from '../../shared/upstream-types.ts';
import { apiGet } from '../api.ts';
import { HapticButton } from '../components/Haptic.tsx';
import { PullToRefresh } from '../components/PullToRefresh.tsx';
import { TripFiltersSheet } from '../components/TripFiltersSheet.tsx';
import {
  Badge,
  type BadgeTone,
  EmptyState,
  ErrorState,
  RefreshButton,
  RelativeTime,
  SegmentedControl,
  Skeleton,
} from '../components/Ui.tsx';
import { hasAnyAssistedDriving, PARKING_CAUSE_LABEL } from '../lib/aggregate.ts';
import { formatCrossBorderLabel, indexTripCountries } from '../lib/country.ts';
import {
  durationMs,
  formatDate,
  formatDateTime,
  formatDuration,
  formatMinutes,
  formatNumber,
  formatTime,
  MISSING,
} from '../lib/format.ts';
import { DARK_STYLE_URL } from '../lib/map.ts';
import maplibregl, { markerElement } from '../lib/maplibre.ts';
import { useSettings } from '../lib/settings-context.tsx';
import {
  activeFilterCount,
  buildActiveFilterChips,
  DEFAULT_TRIP_FILTERS,
  filterAndSortTrips,
  hasActiveFilters,
  parseTripFilters,
  serializeTripFilters,
  type TripFilters,
} from '../lib/trip-filters.ts';
import { usePolling } from '../lib/use-polling.ts';
import { navigate, ROUTES, type RoutePath, useLocationSearch } from '../router.ts';

type ActivitySegment = 'drives' | 'parking' | 'sentry';
type SentryFilter = 'all' | SentryEventKind;

const SEGMENT_OPTIONS: { value: ActivitySegment; label: string }[] = [
  { value: 'drives', label: 'Drives' },
  { value: 'parking', label: 'Parking' },
  { value: 'sentry', label: 'Sentry' },
];

const SENTRY_FILTER_OPTIONS: { value: SentryFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'panic', label: 'Panic' },
  { value: 'aware', label: 'Aware' },
];

function segmentForRoute(route: RoutePath): ActivitySegment {
  if (route === ROUTES.parking) return 'parking';
  if (route === ROUTES.sentry) return 'sentry';
  return 'drives';
}

function routeForSegment(seg: ActivitySegment): RoutePath {
  if (seg === 'parking') return ROUTES.parking;
  if (seg === 'sentry') return ROUTES.sentry;
  return ROUTES.trips;
}

function causeTone(cause: ParkingCause | null): BadgeTone {
  switch (cause) {
    case 'sentry':
      return 'warn';
    case 'climate':
      return 'info';
    case 'overheat_protection':
      return 'danger';
    default:
      return 'neutral';
  }
}

function TripMiniMap({ trip }: { trip: Trip }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    const { start_lat: startLat, start_lon: startLon, end_lat: endLat, end_lon: endLon } = trip;
    if (!el || startLat === null || startLon === null) return;

    // MapLibre order is [lng, lat].
    const start: [number, number] = [startLon, startLat];
    const end: [number, number] | null = endLat !== null && endLon !== null ? [endLon, endLat] : null;
    const destLat = trip.dest_lat ?? null;
    const destLon = trip.dest_lon ?? null;
    const dest: [number, number] | null = destLat !== null && destLon !== null ? [destLon, destLat] : null;

    const map = new maplibregl.Map({
      container: el,
      style: DARK_STYLE_URL,
      center: start,
      zoom: 13,
      interactive: false,
      attributionControl: false,
    });

    new maplibregl.Marker({ element: markerElement('trip-marker trip-marker--start') }).setLngLat(start).addTo(map);

    if (end) {
      new maplibregl.Marker({ element: markerElement('trip-marker trip-marker--end') }).setLngLat(end).addTo(map);
    }
    if (dest) {
      new maplibregl.Marker({ element: markerElement('trip-marker trip-marker--dest') }).setLngLat(dest).addTo(map);
    }

    if (end || dest) {
      const bounds = new maplibregl.LngLatBounds().extend(start);
      if (end) bounds.extend(end);
      if (dest) bounds.extend(dest);
      const frameTrip = () => {
        const camera = map.cameraForBounds(bounds, { padding: 22, maxZoom: 15 });
        if (camera) map.jumpTo(camera);
      };
      map.on('load', () => {
        if (end) {
          map.addSource('trip', {
            type: 'geojson',
            data: {
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates: [start, end] },
            },
          });
          map.addLayer({
            id: 'trip-line',
            type: 'line',
            source: 'trip',
            paint: { 'line-color': '#2ec4b6', 'line-width': 2.5, 'line-opacity': 0.85, 'line-dasharray': [5, 5] },
          });
        }
        frameTrip();
        map.on('resize', frameTrip);
      });
    }

    const raf = requestAnimationFrame(() => map.resize());
    return () => {
      cancelAnimationFrame(raf);
      map.remove();
    };
  }, [trip]);

  return <div ref={ref} class="mini-map" />;
}

function SentryMiniMap({ event }: { event: SentryEvent }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || event.lat === null || event.lon === null) return;
    const center: [number, number] = [event.lon, event.lat];
    const map = new maplibregl.Map({
      container: el,
      style: DARK_STYLE_URL,
      center,
      zoom: 15,
      interactive: false,
      attributionControl: false,
    });
    const cls = event.kind === 'panic' ? 'sentry-marker sentry-marker--panic' : 'sentry-marker sentry-marker--aware';
    const pinEl = markerElement(cls, 'sentry-marker__halo', 'sentry-marker__dot');
    const dot = pinEl.querySelector('.sentry-marker__dot');
    if (dot) dot.textContent = '!';
    new maplibregl.Marker({ element: pinEl }).setLngLat(center).addTo(map);
    const raf = requestAnimationFrame(() => map.resize());
    return () => {
      cancelAnimationFrame(raf);
      map.remove();
    };
  }, [event]);

  return (
    <div>
      <div ref={ref} class="mini-map" />
      {event.lat !== null && event.lon !== null && (
        <div class="mini-map__caption num">
          {event.lat.toFixed(4)}, {event.lon.toFixed(4)}
        </div>
      )}
    </div>
  );
}

interface ActivityBundle {
  trips: Trip[];
  parking: ParkingSession[];
  sentry: SentryEvent[];
}

async function fetchActivityBundle(signal: AbortSignal): Promise<ActivityBundle> {
  const [tripsRes, parkingRes, sentryRes] = await Promise.all([
    apiGet('trips', { limit: 1000 }, signal),
    apiGet('parking', { limit: 200 }, signal).catch(() => ({ vin: '', sessions: [] })),
    apiGet('sentry', { limit: 200 }, signal).catch(() => ({ vin: '', events: [] })),
  ]);
  return {
    trips: tripsRes.trips,
    parking: parkingRes.sessions,
    sentry: sentryRes.events,
  };
}

function FilterIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.1"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="7" y1="12" x2="17" y2="12" />
      <line x1="10" y1="18" x2="14" y2="18" />
    </svg>
  );
}

export function TripsView({ route = ROUTES.trips }: { route?: RoutePath }) {
  const { settings } = useSettings();
  const search = useLocationSearch();
  const { data, error, loading, refresh } = usePolling(fetchActivityBundle, 0);

  const segment = segmentForRoute(route);
  const queryParams = useMemo(() => new URLSearchParams(search), [search]);
  const highlightedEventId = useMemo(() => {
    const raw = queryParams.get('event');
    const n = raw ? Number(raw) : Number.NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  }, [queryParams]);
  const parkingFilterId = useMemo(() => {
    const raw = queryParams.get('parking');
    const n = raw ? Number(raw) : Number.NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  }, [queryParams]);

  // undefined = initial load (auto-expand newest trip with coordinates); null = user collapsed all.
  const [expandedTripId, setExpandedTripId] = useState<number | null | undefined>(undefined);
  const [expandedSentryId, setExpandedSentryId] = useState<number | null>(null);
  const [sentryFilter, setSentryFilter] = useState<SentryFilter>('all');
  const [filtersOpen, setFiltersOpen] = useState(false);

  useEffect(() => {
    if (highlightedEventId !== null) {
      setExpandedSentryId(highlightedEventId);
      setSentryFilter('all');
    }
  }, [highlightedEventId]);

  const trips = data?.trips ?? [];
  const parking = data?.parking ?? [];
  const sentryEvents = data?.sentry ?? [];
  const showAssisted = useMemo(() => hasAnyAssistedDriving(trips), [trips]);
  const homeConfigured = hasHome(settings);

  const filters = useMemo(
    () => (segment === 'drives' ? parseTripFilters(search) : DEFAULT_TRIP_FILTERS),
    [segment, search],
  );
  const countryIndex = useMemo(() => indexTripCountries(trips), [trips]);
  const visibleTrips = useMemo(
    () => (segment === 'drives' ? filterAndSortTrips(trips, filters, { settings, countryIndex }) : trips),
    [segment, trips, filters, settings, countryIndex],
  );
  const filterCount = useMemo(() => activeFilterCount(filters), [filters]);
  const activeChips = useMemo(() => buildActiveFilterChips(filters), [filters]);
  const filtersActive = hasActiveFilters(filters);

  const updateFilters = (next: TripFilters) => {
    const qs = serializeTripFilters(next, segment === 'drives' ? search : '');
    navigate(`${ROUTES.trips}${qs}`, true, false);
  };

  const parkingById = useMemo(() => {
    const m = new Map<number, ParkingSession>();
    for (const p of parking) m.set(p.id, p);
    return m;
  }, [parking]);

  const defaultExpandedTripId = visibleTrips.find((t) => t.start_lat !== null && t.start_lon !== null)?.id ?? null;
  const activeExpandedTripId = expandedTripId === undefined ? defaultExpandedTripId : expandedTripId;

  const filteredSentry = useMemo(() => {
    return sentryEvents.filter((ev) => {
      if (sentryFilter !== 'all' && ev.kind !== sentryFilter) return false;
      if (parkingFilterId !== null && ev.parking_session_id !== parkingFilterId) return false;
      return true;
    });
  }, [sentryEvents, sentryFilter, parkingFilterId]);

  const parkingSummary = useMemo(() => {
    let kwh = 0;
    let rangeKm = 0;
    for (const s of parking) {
      if (typeof s.energy_lost_kwh === 'number') kwh += s.energy_lost_kwh;
      if (typeof s.range_lost_km === 'number') rangeKm += s.range_lost_km;
    }
    return {
      count: parking.length,
      kwh: Math.round(kwh * 10) / 10,
      rangeKm: Math.round(rangeKm),
    };
  }, [parking]);

  const placeLabelFor = (lat: number | null, lon: number | null, placeName: string | null): string => {
    if (isAtHome(lat, lon, settings)) return 'Home';
    if (placeName) return placeName;
    return 'Parked location';
  };

  const title = segment === 'parking' ? 'Parking' : segment === 'sentry' ? 'Sentry' : 'Trips';
  const drivesSubtitle =
    filtersActive || visibleTrips.length !== trips.length
      ? `${visibleTrips.length} of ${trips.length} trip${trips.length === 1 ? '' : 's'}`
      : `${trips.length} trip${trips.length === 1 ? '' : 's'}`;
  const subtitle = !data
    ? 'History'
    : segment === 'drives'
      ? drivesSubtitle
      : segment === 'parking'
        ? `${parkingSummary.count} session${parkingSummary.count === 1 ? '' : 's'} · ${formatNumber(parkingSummary.kwh, 'kWh', 1)} lost`
        : `${filteredSentry.length} event${filteredSentry.length === 1 ? '' : 's'}`;

  return (
    <PullToRefresh onRefresh={refresh} refreshing={loading && Boolean(data)}>
      <div class="view view--enter">
        <header class="view-header">
          <div>
            <h1>{title}</h1>
            <div class="view-subtitle num">{subtitle}</div>
          </div>
          <RefreshButton onClick={refresh} spinning={loading} />
        </header>

        <div class="activity-toolbar stack-sm">
          <SegmentedControl
            options={SEGMENT_OPTIONS}
            value={segment}
            onChange={(next) => navigate(routeForSegment(next), true)}
            ariaLabel="Activity section"
          />

          {segment === 'drives' && data && trips.length > 0 && (
            <>
              <div class="filter-bar" role="toolbar" aria-label="Quick trip filters">
                <HapticButton
                  class={filters.range === '7d' ? 'chip-btn filter-chip filter-chip--active' : 'chip-btn filter-chip'}
                  aria-pressed={filters.range === '7d'}
                  onClick={() =>
                    updateFilters({
                      ...filters,
                      range: filters.range === '7d' ? null : '7d',
                      from: null,
                      to: null,
                    })
                  }
                >
                  7 days
                </HapticButton>
                <HapticButton
                  class={filters.range === '30d' ? 'chip-btn filter-chip filter-chip--active' : 'chip-btn filter-chip'}
                  aria-pressed={filters.range === '30d'}
                  onClick={() =>
                    updateFilters({
                      ...filters,
                      range: filters.range === '30d' ? null : '30d',
                      from: null,
                      to: null,
                    })
                  }
                >
                  30 days
                </HapticButton>
                {homeConfigured && (
                  <HapticButton
                    class={
                      filters.place === 'home_any' ? 'chip-btn filter-chip filter-chip--active' : 'chip-btn filter-chip'
                    }
                    aria-pressed={filters.place === 'home_any'}
                    onClick={() =>
                      updateFilters({
                        ...filters,
                        place: filters.place === 'home_any' ? null : 'home_any',
                      })
                    }
                  >
                    Home
                  </HapticButton>
                )}
                <HapticButton
                  class={
                    filterCount > 0 || filters.sort !== 'newest'
                      ? 'chip-btn filter-chip filter-chip--active'
                      : 'chip-btn filter-chip'
                  }
                  aria-haspopup="dialog"
                  aria-expanded={filtersOpen}
                  onClick={() => setFiltersOpen(true)}
                >
                  <FilterIcon />
                  <span>Filters</span>
                  {filterCount > 0 && <span class="filter-chip__badge num">{filterCount}</span>}
                </HapticButton>
              </div>

              {activeChips.length > 0 && (
                <section class="active-filters" aria-label="Active filters">
                  {activeChips.map((chip) => (
                    <HapticButton
                      key={chip.key}
                      class="chip-btn active-chip"
                      aria-label={`Remove ${chip.label} filter`}
                      onClick={() => updateFilters(chip.clear(filters))}
                    >
                      <span>{chip.label}</span>
                      <span class="active-chip__x" aria-hidden="true">
                        ×
                      </span>
                    </HapticButton>
                  ))}
                  {activeChips.length > 1 && (
                    <HapticButton
                      class="chip-btn active-chip active-chip--clear"
                      onClick={() => updateFilters(DEFAULT_TRIP_FILTERS)}
                    >
                      Clear all
                    </HapticButton>
                  )}
                </section>
              )}
            </>
          )}

          {segment === 'sentry' && data && sentryEvents.length > 0 && (
            <SegmentedControl
              options={SENTRY_FILTER_OPTIONS}
              value={sentryFilter}
              onChange={setSentryFilter}
              ariaLabel="Filter Sentry events"
            />
          )}

          {segment === 'sentry' && parkingFilterId !== null && (
            <div class="hint-banner">
              <span>Showing Sentry events from one parking session.</span>
              <HapticButton class="hint-banner__cta" onClick={() => navigate(ROUTES.sentry, true)}>
                Show all
              </HapticButton>
            </div>
          )}
        </div>

        {loading && !data && (
          <div class="stack">
            <Skeleton height={116} />
            <Skeleton height={116} />
            <Skeleton height={116} />
          </div>
        )}

        {error && !data && <ErrorState message="Could not load activity." onRetry={refresh} />}

        {/* --- Drives segment --- */}
        {data && segment === 'drives' && trips.length === 0 && (
          <EmptyState title="No trips yet" description="Trips appear here after your next drive." />
        )}

        {data && segment === 'drives' && trips.length > 0 && visibleTrips.length === 0 && (
          <div class="stack-sm">
            <EmptyState title="No matching trips" description="Try another filter or clear your filters." />
            {(filtersActive || filters.sort !== 'newest') && (
              <div class="filter-empty-reset">
                <HapticButton class="btn" onClick={() => updateFilters(DEFAULT_TRIP_FILTERS)}>
                  Reset filters
                </HapticButton>
              </div>
            )}
          </div>
        )}

        {data && segment === 'drives' && visibleTrips.length > 0 && (
          <div class="stack">
            {visibleTrips.map((trip) => {
              const dur = durationMs(trip.started_at, trip.ended_at);
              const socUsed =
                trip.start_soc !== null && trip.end_soc !== null
                  ? Math.round((trip.start_soc - trip.end_soc) * 10) / 10
                  : null;
              const hasCoords = trip.start_lat !== null && trip.start_lon !== null;
              const isOpen = activeExpandedTripId === trip.id;
              const hasAssisted = typeof trip.assisted_km === 'number' && Number.isFinite(trip.assisted_km);
              const crossBorder = formatCrossBorderLabel(countryIndex.get(trip.id));

              return (
                <article key={trip.id} class="card list-card">
                  <button
                    type="button"
                    class="list-card__btn"
                    disabled={!hasCoords}
                    aria-expanded={hasCoords ? isOpen : undefined}
                    onClick={() => hasCoords && setExpandedTripId(isOpen ? null : trip.id)}
                  >
                    <div class="list-card__top">
                      <div>
                        <div class="list-card__date">
                          {trip.dest_name ? trip.dest_name : formatDate(trip.started_at)}
                        </div>
                        <div class="list-card__time">
                          {trip.dest_name ? `${formatDate(trip.started_at)} · ` : ''}
                          {formatTime(trip.started_at)} → {trip.ended_at ? formatTime(trip.ended_at) : 'in progress'}
                        </div>
                      </div>
                      <div class="list-card__right">
                        <span class="list-card__primary num">{formatNumber(trip.distance_km, 'km', 1)}</span>
                        <div class="list-card__badges">
                          {crossBorder && <Badge tone="info">{crossBorder}</Badge>}
                          {typeof trip.wh_per_km === 'number' && (
                            <Badge tone="neutral">{formatNumber(trip.wh_per_km, 'Wh/km', 0)}</Badge>
                          )}
                          {showAssisted && hasAssisted && typeof trip.assisted_pct === 'number' && (
                            <Badge tone="accent">{formatNumber(trip.assisted_pct, '%', 0)} assisted</Badge>
                          )}
                          {trip.status === 'open' && <Badge tone="ok">In progress</Badge>}
                        </div>
                      </div>
                    </div>

                    <div class="list-card__metrics num">
                      <span>Duration {formatDuration(dur)}</span>
                      <span>
                        Battery{' '}
                        {trip.start_soc !== null && trip.end_soc !== null
                          ? `${formatNumber(trip.start_soc, '%', 0)}→${formatNumber(trip.end_soc, '%', 0)}${socUsed !== null ? ` (-${formatNumber(socUsed, '%', 0)})` : ''}`
                          : MISSING}
                      </span>
                      {typeof trip.energy_used_kwh === 'number' && (
                        <span>Energy {formatNumber(trip.energy_used_kwh, 'kWh', 1)}</span>
                      )}
                      {showAssisted && hasAssisted && (
                        <span>
                          Assisted {formatNumber(trip.assisted_km, 'km', 1)}
                          {typeof trip.assisted_pct === 'number' ? ` (${formatNumber(trip.assisted_pct, '%', 0)})` : ''}
                        </span>
                      )}
                      {showAssisted && !hasAssisted && trip.assisted_reset_detected === 1 && (
                        <span>Assisted unknown (counter reset)</span>
                      )}
                      <span>
                        Speed{' '}
                        {typeof trip.avg_speed_kmh === 'number'
                          ? `avg ${formatNumber(trip.avg_speed_kmh, 'km/h', 0)} · max ${formatNumber(trip.max_speed_kmh, 'km/h', 0)}`
                          : `max ${formatNumber(trip.max_speed_kmh, 'km/h', 0)}`}
                      </span>
                      {typeof trip.avg_outside_temp_c === 'number' && (
                        <span>Outside {formatNumber(trip.avg_outside_temp_c, '°C', 1)}</span>
                      )}
                    </div>

                    {hasCoords && (
                      <div class="trip-map-toggle">
                        <span>{isOpen ? 'Hide route map' : 'Show route map'}</span>
                        <svg
                          class={isOpen ? 'trip-map-toggle__icon trip-map-toggle__icon--open' : 'trip-map-toggle__icon'}
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="2.2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          aria-hidden="true"
                        >
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      </div>
                    )}
                  </button>
                  {isOpen && hasCoords && <TripMiniMap trip={trip} />}
                </article>
              );
            })}
          </div>
        )}

        {/* --- Parking drain segment --- */}
        {data && segment === 'parking' && parking.length === 0 && (
          <EmptyState
            title="No parking sessions yet"
            description="Idle drain sessions appear here between drives and charges."
          />
        )}

        {data && segment === 'parking' && parking.length > 0 && (
          <div class="stack">
            {parking.map((session) => {
              const durMs =
                typeof session.duration_s === 'number'
                  ? session.duration_s * 1000
                  : durationMs(session.started_at, session.ended_at);
              const place = placeLabelFor(session.lat, session.lon, session.place_name);
              const cause = session.likely_cause ?? 'standby';

              return (
                <article key={session.id} class="card list-card">
                  <div class="list-card__top">
                    <div>
                      <div class="list-card__date">{place}</div>
                      <div class="list-card__time">
                        {formatDate(session.started_at)} · {formatTime(session.started_at)} →{' '}
                        {session.ended_at ? formatTime(session.ended_at) : 'parked now'}
                      </div>
                    </div>
                    <div class="list-card__right">
                      <span class="list-card__primary num">
                        {typeof session.energy_lost_kwh === 'number'
                          ? `-${formatNumber(session.energy_lost_kwh, 'kWh', 1)}`
                          : MISSING}
                      </span>
                      <div class="list-card__badges">
                        <Badge tone={causeTone(cause)}>{PARKING_CAUSE_LABEL[cause]}</Badge>
                        {session.status === 'open' && <Badge tone="ok">Parked now</Badge>}
                        {session.low_confidence && <Badge tone="neutral">Estimated</Badge>}
                      </div>
                    </div>
                  </div>

                  <div class="list-card__metrics num">
                    <span>Duration {formatDuration(durMs)}</span>
                    {typeof session.range_lost_km === 'number' && (
                      <span>Range -{formatNumber(session.range_lost_km, 'km', 1)}</span>
                    )}
                    {typeof session.drain_pct_per_day === 'number' && (
                      <span>Rate {formatNumber(session.drain_pct_per_day, '%/day', 1)}</span>
                    )}
                    {session.start_soc !== null && session.end_soc !== null && (
                      <span>
                        Battery {formatNumber(session.start_soc, '%', 0)}→{formatNumber(session.end_soc, '%', 0)}
                      </span>
                    )}
                    {session.sentry_minutes >= 1 && <span>Sentry {formatMinutes(session.sentry_minutes)}</span>}
                    {session.hvac_minutes >= 1 && (
                      <span>
                        {session.overheat_protect_active ? 'Overheat protect' : 'Climate'}{' '}
                        {formatMinutes(session.hvac_minutes)}
                      </span>
                    )}
                  </div>

                  {session.sentry_events_count > 0 && (
                    <div class="parking-footer">
                      <HapticButton
                        class="chip-btn chip-btn--warn"
                        onClick={() => navigate(`${ROUTES.sentry}?parking=${session.id}`)}
                      >
                        {session.sentry_events_count} Sentry event{session.sentry_events_count === 1 ? '' : 's'} →
                      </HapticButton>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {/* --- Sentry event log segment --- */}
        {data && segment === 'sentry' && sentryEvents.length === 0 && (
          <EmptyState
            title="No Sentry events yet"
            description="Sentry Aware and Panic events will appear here with time and location."
          />
        )}

        {data && segment === 'sentry' && sentryEvents.length > 0 && filteredSentry.length === 0 && (
          <EmptyState title="No matching Sentry events" description="Try another filter to see all events." />
        )}

        {data && segment === 'sentry' && filteredSentry.length > 0 && (
          <div class="stack">
            {filteredSentry.map((ev) => {
              const linkedParking = ev.parking_session_id ? parkingById.get(ev.parking_session_id) : undefined;
              const place = placeLabelFor(ev.lat, ev.lon, linkedParking?.place_name ?? null);
              const hasCoords = ev.lat !== null && ev.lon !== null;
              const isExpanded = expandedSentryId === ev.id;
              const isHighlighted = highlightedEventId === ev.id;

              return (
                <article key={ev.id} class={`card list-card${isHighlighted ? ' list-card--highlight' : ''}`}>
                  <div class="list-card__top">
                    <div>
                      <div class="list-card__date">{place}</div>
                      <div class="list-card__time">{formatDateTime(ev.ts)}</div>
                    </div>
                    <div class="list-card__right">
                      <div class="list-card__badges">
                        <Badge tone={ev.kind === 'panic' ? 'danger' : 'warn'}>
                          {ev.kind === 'panic' ? 'Sentry Panic' : 'Sentry Aware'}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  <div class="list-card__metrics">
                    <span>
                      <RelativeTime iso={ev.ts} />
                    </span>
                    {ev.prev_state && (
                      <span>
                        {ev.prev_state} → {ev.state}
                      </span>
                    )}
                  </div>

                  {hasCoords && (
                    <div class="sentry-actions">
                      <HapticButton class="link-btn" onClick={() => setExpandedSentryId(isExpanded ? null : ev.id)}>
                        {isExpanded ? 'Hide mini-map' : 'Preview location'}
                      </HapticButton>
                      <HapticButton class="link-btn" onClick={() => navigate(`${ROUTES.map}?sentry=${ev.id}`)}>
                        Show on Map →
                      </HapticButton>
                    </div>
                  )}

                  {isExpanded && hasCoords && <SentryMiniMap event={ev} />}
                </article>
              );
            })}
          </div>
        )}
        {segment === 'drives' && (
          <TripFiltersSheet
            open={filtersOpen}
            filters={filters}
            trips={trips}
            countryIndex={countryIndex}
            settings={settings}
            showAssisted={showAssisted}
            onApply={(next) => {
              updateFilters(next);
              setFiltersOpen(false);
            }}
            onReset={() => updateFilters(DEFAULT_TRIP_FILTERS)}
            onClose={() => setFiltersOpen(false)}
          />
        )}
      </div>
    </PullToRefresh>
  );
}
