import { useEffect, useRef, useState } from 'preact/hooks';
import type { Trip } from '../../shared/upstream-types.ts';
import { apiGet } from '../api.ts';
import { PullToRefresh } from '../components/PullToRefresh.tsx';
import { Badge, EmptyState, ErrorState, RefreshButton, Skeleton } from '../components/Ui.tsx';
import { durationMs, formatDate, formatDuration, formatNumber, formatTime, MISSING } from '../lib/format.ts';
import { DARK_STYLE_URL } from '../lib/map.ts';
import maplibregl, { markerElement } from '../lib/maplibre.ts';
import { usePolling } from '../lib/use-polling.ts';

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

export function TripsView() {
  const { data, error, loading, refresh } = usePolling((signal) => apiGet('trips', { limit: 200 }, signal), 0);
  // undefined = initial load (auto-expand newest trip with coordinates); null = user collapsed all.
  const [expandedId, setExpandedId] = useState<number | null | undefined>(undefined);

  const trips = data?.trips ?? [];
  const defaultExpandedId = trips.find((t) => t.start_lat !== null && t.start_lon !== null)?.id ?? null;
  const activeExpandedId = expandedId === undefined ? defaultExpandedId : expandedId;

  return (
    <PullToRefresh onRefresh={refresh} refreshing={loading && Boolean(data)}>
      <div class="view view--enter">
        <header class="view-header">
          <div>
            <h1>Trips</h1>
            <div class="view-subtitle">{data ? `${trips.length} trip${trips.length === 1 ? '' : 's'}` : 'History'}</div>
          </div>
          <RefreshButton onClick={refresh} spinning={loading} />
        </header>

        {loading && !data && (
          <div class="stack">
            <Skeleton height={116} />
            <Skeleton height={116} />
            <Skeleton height={116} />
          </div>
        )}

        {error && !data && <ErrorState message="Could not load trips." onRetry={refresh} />}

        {data && trips.length === 0 && (
          <EmptyState title="No trips yet" description="Trips appear here after your next drive." />
        )}

        {trips.length > 0 && (
          <div class="stack">
            {trips.map((trip) => {
              const dur = durationMs(trip.started_at, trip.ended_at);
              const socUsed =
                trip.start_soc !== null && trip.end_soc !== null
                  ? Math.round((trip.start_soc - trip.end_soc) * 10) / 10
                  : null;
              const hasCoords = trip.start_lat !== null && trip.start_lon !== null;
              const isOpen = activeExpandedId === trip.id;

              return (
                <article key={trip.id} class="card list-card">
                  <button
                    type="button"
                    class="list-card__btn"
                    disabled={!hasCoords}
                    aria-expanded={hasCoords ? isOpen : undefined}
                    onClick={() => hasCoords && setExpandedId(isOpen ? null : trip.id)}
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
                          {typeof trip.wh_per_km === 'number' && (
                            <Badge tone="neutral">{formatNumber(trip.wh_per_km, 'Wh/km', 0)}</Badge>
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
      </div>
    </PullToRefresh>
  );
}
