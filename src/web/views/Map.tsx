import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { parseLatest } from '../../shared/signals.ts';
import type { LatestResponse, SentryEvent } from '../../shared/upstream-types.ts';
import { apiGet } from '../api.ts';
import { HapticButton } from '../components/Haptic.tsx';
import { Badge, ErrorState, RefreshButton, RelativeTime } from '../components/Ui.tsx';
import { formatDateTime, formatNumber } from '../lib/format.ts';
import { DARK_STYLE_URL, DEFAULT_CENTER, DEFAULT_ZOOM } from '../lib/map.ts';
import maplibregl, { markerElement } from '../lib/maplibre.ts';
import { usePolling } from '../lib/use-polling.ts';
import { navigate, ROUTES, useLocationSearch } from '../router.ts';

const POLL_MS = 30_000;
const CAR_ZOOM = 15;

interface MapBundle {
  latest: LatestResponse;
  sentry: SentryEvent[];
}

async function fetchMapBundle(signal: AbortSignal): Promise<MapBundle> {
  const latest = await apiGet('latest', {}, signal);
  const sentryRes = await apiGet('sentry', { limit: 100 }, signal).catch(() => ({ vin: '', events: [] }));
  return { latest, sentry: sentryRes.events };
}

export function MapView() {
  const search = useLocationSearch();
  const { data, error, loading, refresh } = usePolling(fetchMapBundle, POLL_MS);
  const status = useMemo(
    () => (data?.latest ? parseLatest(data.latest.vin, data.latest.latest) : null),
    [data?.latest],
  );
  const sentryEvents = useMemo(
    () => (data?.sentry ?? []).filter((e) => e.lat !== null && e.lon !== null),
    [data?.sentry],
  );

  const deepLinkSentryId = useMemo(() => {
    const raw = new URLSearchParams(search).get('sentry');
    const n = raw ? Number(raw) : Number.NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  }, [search]);

  const [showSentry, setShowSentry] = useState(true);
  const [selectedSentry, setSelectedSentry] = useState<SentryEvent | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const sentryMarkersRef = useRef<maplibregl.Marker[]>([]);
  const centeredOnceRef = useRef(false);

  const pos = status?.location?.value ?? null;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = new maplibregl.Map({
      container: el,
      style: DARK_STYLE_URL,
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      attributionControl: false,
    });
    // Attribution (OpenFreeMap / OpenMapTiles / OpenStreetMap) is required. MapLibre's default
    // bottom-right corner sits under the fixed tab bar and the position card, so it goes top-left.
    map.addControl(new maplibregl.AttributionControl(), 'top-left');
    mapRef.current = map;

    const raf = requestAnimationFrame(() => map.resize());
    const onResize = () => map.resize();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') map.resize();
    };
    addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelAnimationFrame(raf);
      removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      for (const m of sentryMarkersRef.current) m.remove();
      sentryMarkersRef.current = [];
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      centeredOnceRef.current = false;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pos) return;
    const lngLat: [number, number] = [pos.lon, pos.lat];

    if (!markerRef.current) {
      markerRef.current = new maplibregl.Marker({
        element: markerElement('car-marker', 'car-marker__halo', 'car-marker__dot'),
      })
        .setLngLat(lngLat)
        .addTo(map);
    } else {
      markerRef.current.setLngLat(lngLat);
    }

    if (!centeredOnceRef.current && deepLinkSentryId === null) {
      map.jumpTo({ center: lngLat, zoom: CAR_ZOOM });
      centeredOnceRef.current = true;
    }
  }, [pos, deepLinkSentryId]);

  // Render Sentry event markers on the map
  useEffect(() => {
    const map = mapRef.current;
    for (const m of sentryMarkersRef.current) m.remove();
    sentryMarkersRef.current = [];
    if (!map || !showSentry) return;

    for (const ev of sentryEvents) {
      if (ev.lat === null || ev.lon === null) continue;
      const isSelected = selectedSentry?.id === ev.id;
      const cls = [
        'sentry-marker',
        ev.kind === 'panic' ? 'sentry-marker--panic' : 'sentry-marker--aware',
        isSelected ? 'sentry-marker--selected' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const el = markerElement(cls, 'sentry-marker__dot');
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', `Sentry ${ev.kind} event`);
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        setSelectedSentry(ev);
        if (ev.lat !== null && ev.lon !== null) {
          map.easeTo({ center: [ev.lon, ev.lat], zoom: Math.max(map.getZoom(), CAR_ZOOM) });
        }
      });
      const marker = new maplibregl.Marker({ element: el }).setLngLat([ev.lon, ev.lat]).addTo(map);
      sentryMarkersRef.current.push(marker);
    }
  }, [sentryEvents, showSentry, selectedSentry]);

  // Focus deep-linked Sentry event (?sentry=<id>)
  useEffect(() => {
    if (deepLinkSentryId === null || sentryEvents.length === 0) return;
    const match = sentryEvents.find((e) => e.id === deepLinkSentryId);
    if (!match || match.lat === null || match.lon === null) return;
    setShowSentry(true);
    setSelectedSentry(match);
    const map = mapRef.current;
    if (map) {
      map.easeTo({ center: [match.lon, match.lat], zoom: Math.max(map.getZoom(), CAR_ZOOM) });
      centeredOnceRef.current = true;
    }
  }, [deepLinkSentryId, sentryEvents]);

  const recenter = () => {
    const map = mapRef.current;
    if (!map) return;
    setSelectedSentry(null);
    if (pos) {
      map.easeTo({ center: [pos.lon, pos.lat], zoom: Math.max(map.getZoom(), CAR_ZOOM) });
    } else {
      map.easeTo({ center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM });
    }
  };

  return (
    <div class="map-view">
      <div ref={containerRef} class="map-canvas" />

      <div class="map-controls">
        {sentryEvents.length > 0 && (
          <HapticButton
            class={showSentry ? 'btn map-btn map-btn--active' : 'btn map-btn'}
            aria-pressed={showSentry}
            onClick={() => {
              setShowSentry((prev) => {
                if (prev) setSelectedSentry(null);
                return !prev;
              });
            }}
          >
            Sentry ({sentryEvents.length})
          </HapticButton>
        )}
        <HapticButton class="btn map-btn" onClick={recenter}>
          Recenter
        </HapticButton>
        <RefreshButton onClick={refresh} spinning={loading} />
      </div>

      <div class="map-overlay">
        {selectedSentry ? (
          <div class="map-card">
            <div class="map-card__row">
              <Badge tone={selectedSentry.kind === 'panic' ? 'danger' : 'warn'}>
                {selectedSentry.kind === 'panic' ? 'Sentry Panic' : 'Sentry Aware'}
              </Badge>
              <strong>{formatDateTime(selectedSentry.ts)}</strong>
            </div>
            <div class="map-card__sub">
              {selectedSentry.lat !== null && selectedSentry.lon !== null && (
                <span class="num">
                  {selectedSentry.lat.toFixed(5)}, {selectedSentry.lon.toFixed(5)}
                </span>
              )}
              <span>·</span>
              <RelativeTime iso={selectedSentry.ts} />
            </div>
            <div class="map-card__actions">
              <HapticButton class="link-btn" onClick={() => navigate(`${ROUTES.sentry}?event=${selectedSentry.id}`)}>
                Open in Sentry log →
              </HapticButton>
              <HapticButton class="link-btn" onClick={() => setSelectedSentry(null)}>
                Dismiss
              </HapticButton>
            </div>
          </div>
        ) : error && !status ? (
          <ErrorState message="Location unavailable." onRetry={refresh} />
        ) : (
          <div class="map-card">
            <div class="map-card__row">
              <strong>Current location</strong>
              {status?.gear && <Badge tone="neutral">{status.gear.value}</Badge>}
              {status?.speedKmh && status.speedKmh.value > 0 && (
                <Badge tone="info">{formatNumber(status.speedKmh.value, 'km/h', 0)}</Badge>
              )}
            </div>
            <div class="map-card__sub">
              {pos ? (
                <>
                  <span class="num">
                    {pos.lat.toFixed(5)}, {pos.lon.toFixed(5)}
                  </span>
                  <span>·</span>
                  <RelativeTime iso={status?.location?.updatedAt ?? status?.lastUpdate} />
                </>
              ) : (
                <span>Location unknown</span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
