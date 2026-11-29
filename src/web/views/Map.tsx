import { useEffect, useMemo, useRef } from 'preact/hooks';
import { parseLatest } from '../../shared/signals.ts';
import { apiGet } from '../api.ts';
import { HapticButton } from '../components/Haptic.tsx';
import { Badge, ErrorState, RefreshButton, RelativeTime } from '../components/Ui.tsx';
import { formatNumber } from '../lib/format.ts';
import { DARK_STYLE_URL, DEFAULT_CENTER, DEFAULT_ZOOM } from '../lib/map.ts';
import maplibregl, { markerElement } from '../lib/maplibre.ts';
import { usePolling } from '../lib/use-polling.ts';

const POLL_MS = 30_000;
const CAR_ZOOM = 15;

export function MapView() {
  const { data, error, loading, refresh } = usePolling((signal) => apiGet('latest', {}, signal), POLL_MS);
  const status = useMemo(() => (data ? parseLatest(data.vin, data.latest) : null), [data]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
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

    // MapLibre measures its container once at creation; re-measure once laid out, on resize and
    // when the page comes back to the foreground (the old Leaflet invalidateSize()).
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

    if (!centeredOnceRef.current) {
      map.jumpTo({ center: lngLat, zoom: CAR_ZOOM });
      centeredOnceRef.current = true;
    }
  }, [pos]);

  const recenter = () => {
    const map = mapRef.current;
    if (!map) return;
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
        <HapticButton class="btn map-btn" onClick={recenter}>
          Recenter
        </HapticButton>
        <RefreshButton onClick={refresh} spinning={loading} />
      </div>

      <div class="map-overlay">
        {error && !status ? (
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
                  <span>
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
